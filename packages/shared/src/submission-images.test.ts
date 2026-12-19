import { describe, expect, test } from "vitest";
import {
  SUBMISSION_IMAGE_MAX_BYTES,
  SUBMISSION_IMAGES_MAX,
  detectSubmissionImageType,
  editSubmissionFormSchema,
  submissionSchema,
  submitFormSchema,
} from "./index";

// 提出物の画像（#75 の PR 2）の共有の決まり。先頭のバイトでの種類の見分けと、multipart の本文の枚数・大きさ・版の検証を確かめる

const head = (...values: number[]) => new Uint8Array(values);
// このパッケージの型は DOM を読まないので、File は実行環境（Node）のものを形だけの型で取り出す
const NodeFile = (
  globalThis as unknown as {
    File: new (parts: Uint8Array[], name: string, options: { type: string }) => { size: number };
  }
).File;
/** size バイトのファイル（中身は 0 で埋める。大きさだけを見るので種類は問わない） */
const fileOf = (size: number) =>
  new NodeFile([new Uint8Array(size)], "x.png", { type: "image/png" });
const paths = (result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.success ? undefined : result.error?.issues.map((issue) => issue.path);

describe("detectSubmissionImageType", () => {
  test.each([
    ["JPEG", head(0xff, 0xd8, 0xff, 0xe0), "image/jpeg"],
    ["PNG", head(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0), "image/png"],
    ["WebP", head(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50), "image/webp"],
  ])("%s を見分ける", (_, bytes, expected) => {
    expect(detectSubmissionImageType(bytes)).toBe(expected);
  });

  test.each([
    ["GIF", head(0x47, 0x49, 0x46, 0x38, 0x39, 0x61)],
    ["WebP 以外の RIFF（WAV）", head(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x41, 0x56, 0x45)],
    ["途中で切れた PNG", head(0x89, 0x50, 0x4e, 0x47)],
    [
      "SVG（テキスト。<svg）",
      head(0x3c, 0x73, 0x76, 0x67, 0x20, 0x78, 0x6d, 0x6c, 0x6e, 0x73, 0x3d, 0x22),
    ],
    ["空", head()],
  ])("%s は null", (_, bytes) => {
    expect(detectSubmissionImageType(bytes)).toBeNull();
  });
});

describe("submitFormSchema", () => {
  test("画像を省くと 0 枚、残す ID を省くと空", () => {
    expect(submitFormSchema.parse({ body: "内容" })).toEqual({
      body: "内容",
      images: [],
      keepImageIds: [],
    });
  });

  test(`残すものと新しいものの合計が ${SUBMISSION_IMAGES_MAX} 枚までは通り、超えると images のエラー`, () => {
    expect(
      submitFormSchema.safeParse({ body: "a", images: [fileOf(1), fileOf(1)], keepImageIds: ["k"] })
        .success,
    ).toBe(true);
    expect(
      paths(
        submitFormSchema.safeParse({
          body: "a",
          images: [fileOf(1), fileOf(1)],
          keepImageIds: ["k1", "k2"],
        }),
      ),
    ).toEqual([["images"]]);
  });

  test("1 枚の大きさはちょうど上限まで。超えたもの・空のものは、その何枚目かのエラー", () => {
    expect(
      submitFormSchema.safeParse({ body: "a", images: [fileOf(SUBMISSION_IMAGE_MAX_BYTES)] })
        .success,
    ).toBe(true);
    expect(
      paths(
        submitFormSchema.safeParse({
          body: "a",
          images: [fileOf(1), fileOf(SUBMISSION_IMAGE_MAX_BYTES + 1), fileOf(0)],
        }),
      ),
    ).toEqual([
      ["images", 1],
      ["images", 2],
    ]);
  });

  test("ファイルでない images、重なった残す ID、知らない欄を断る", () => {
    expect(submitFormSchema.safeParse({ body: "a", images: ["x"] }).success).toBe(false);
    expect(paths(submitFormSchema.safeParse({ body: "a", keepImageIds: ["k", "k"] }))).toEqual([
      ["keepImageIds"],
    ]);
    expect(submitFormSchema.safeParse({ body: "a", revision: "1" }).success).toBe(false);
  });
});

describe("editSubmissionFormSchema", () => {
  test("版は数字だけの文字列を整数にする", () => {
    expect(editSubmissionFormSchema.parse({ body: "a", revision: "12" }).revision).toBe(12);
  });

  test.each([["0"], ["1e3"], [" 1"], ["1.0"], ["-1"], [""], ["9999999999"]])(
    "版 %j は断る",
    (revision) => {
      expect(paths(editSubmissionFormSchema.safeParse({ body: "a", revision }))).toEqual([
        ["revision"],
      ]);
    },
  );

  test("本文は必須", () => {
    expect(editSubmissionFormSchema.safeParse({ revision: "1" }).success).toBe(false);
  });
});

test("提出物の応答は、画像の種類が決まった 3 つのどれかのときだけ通す", () => {
  const base = { body: "a", revision: 1, createdAt: "x", updatedAt: "x" };
  expect(
    submissionSchema.safeParse({
      ...base,
      images: [{ id: "i", contentType: "image/webp", byteSize: 1 }],
    }).success,
  ).toBe(true);
  expect(
    submissionSchema.safeParse({
      ...base,
      images: [{ id: "i", contentType: "image/gif", byteSize: 1 }],
    }).success,
  ).toBe(false);
});
