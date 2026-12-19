import { describe, expect, test } from "vitest";
import {
  ENCOUNTER_MAX_AGE_SEC,
  assignDeviceSchema,
  closesAtPastIssues,
  createDeviceSchema,
  deviceEncounterInputSchema,
  deviceEncounterResponseSchema,
  encounterGrantsQuerySchema,
  publicHistoryItemSchema,
  timelineItemSchema,
  createTaskSchema,
  memberTaskSchema,
  myHistoryItemSchema,
  sanitizeProfileName,
  taskTextLength,
  updateTaskSchema,
} from "./index";

// 正しい入力。各テストでは 1 項目だけを変えて、その項目の決まりだけを確かめる
const valid = {
  title: "部室の掃除",
  description: "机と床をきれいにする",
  rewardPoints: 100,
  status: "open",
  capacity: 3,
  closesAt: "2026-12-31T09:00:00.000Z",
  type: "contribution",
} as const;

function parse(override: Record<string, unknown>) {
  return createTaskSchema.safeParse({ ...valid, ...override });
}

/** 成功したときの値（整えたあとの値）。失敗したら undefined */
function parsedData(override: Record<string, unknown>) {
  return parse(override).data;
}

/** 失敗したときに、エラーの文の一覧を返す（成功したら undefined） */
function errorMessages(override: Record<string, unknown>) {
  const result = parse(override);
  return result.success ? undefined : result.error.issues.map((issue) => issue.message);
}

/** 家族の絵文字（男性 ZWJ 女性 ZWJ 女の子）。5 コードポイントで、見た目は 1 文字 */
const FAMILY = "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}";

/** 失敗したときに、どの項目のエラーかを返す（成功したら undefined） */
function errorPaths(override: Record<string, unknown>) {
  const result = parse(override);
  return result.success ? undefined : result.error.issues.map((issue) => issue.path[0]);
}

describe("createTaskSchema", () => {
  test("正しい入力は通る", () => {
    expect(parse({}).success).toBe(true);
  });

  describe("タイトル", () => {
    test("50 文字は通る", () => {
      expect(parse({ title: "あ".repeat(50) }).success).toBe(true);
    });
    test("51 文字は断る", () => {
      expect(errorPaths({ title: "あ".repeat(51) })).toEqual(["title"]);
    });
    test("空白だけは断る（前後の空白を取ってから数える）", () => {
      expect(errorPaths({ title: "   " })).toEqual(["title"]);
    });

    test.each([
      ["日本語と英数字", "部室の掃除 2026"],
      ["ZWJ の家族の絵文字", `家族${FAMILY}`],
      ["異体字セレクタ U+FE0F 付きの絵文字", "\u2764\ufe0f"],
      ["漢字の異体字（葛 + U+E0100）", "\u845b\u{e0100}城市"],
    ])("%s は通る", (_, title) => {
      expect(parsedData({ title })?.title).toBe(title);
    });

    test.each([
      ["単独サロゲート", "a\ud800b"],
      ["RLO（U+202E）", "abc\u202edef"],
      ["LRI（U+2066）", "abc\u2066def"],
      ["ALM（U+061C）", "abc\u061cdef"],
      ["NUL", "abc\u0000"],
      ["C1 制御文字（U+0085）", "abc\u0085def"],
      ["タブ", "abc\tdef"],
      ["段落区切り（U+2029）", "abc\u2029def"],
    ])("%s は断る", (_, title) => {
      expect(errorMessages({ title })).toEqual(["タイトルに使えない文字が含まれています"]);
    });

    test.each([
      ["\\n", "上\n下"],
      ["\\r", "上\r下"],
    ])("改行（%s）は断る（1 行）", (_, title) => {
      expect(errorMessages({ title })).toEqual(["タイトルに改行は使えません"]);
    });

    test.each([
      ["ゼロ幅スペースだけ", "\u200b\u200b"],
      ["全角空白だけ", "\u3000\u3000"],
      ["ZWJ と U+FE0F だけ", "\u200d\ufe0f"],
      ["U+034F（結合書記素接合子）だけ", "\u034f"],
      ["点字の空白（U+2800）だけ", "\u2800\u2800"],
      ["ハングルの空白文字だけ", "\u3164"],
      ["空", ""],
    ])("%s は「入力してください」で断る", (_, title) => {
      expect(errorMessages({ title })).toEqual(["タイトルを入力してください"]);
    });

    test("NFC に正規化して保存する（e + 結合アクセント → é）", () => {
      expect(parsedData({ title: "Cafe\u0301" })?.title).toBe("Caf\u00e9");
    });

    test("NFC に正規化してから数える（結合文字 50 組は 50 文字として通る）", () => {
      expect(parse({ title: "e\u0301".repeat(50) }).success).toBe(true);
      expect(errorPaths({ title: "e\u0301".repeat(51) })).toEqual(["title"]);
    });

    test("コードポイントで数える（サロゲートペアの 𠮷 は 1 文字）", () => {
      expect(parse({ title: "\u{20bb7}".repeat(50) }).success).toBe(true);
      expect(errorPaths({ title: "\u{20bb7}".repeat(51) })).toEqual(["title"]);
    });
  });

  describe("説明", () => {
    test("3,000 文字は通る", () => {
      expect(parse({ description: "あ".repeat(3000) }).success).toBe(true);
    });
    test("3,001 文字は断る", () => {
      expect(errorPaths({ description: "あ".repeat(3001) })).toEqual(["description"]);
    });

    test("改行とタブは通る", () => {
      const description = "1. 机を拭く\n2. 床を掃く\n\tゴミは持ち帰る";
      expect(parsedData({ description })?.description).toBe(description);
    });

    test("\\r\\n と \\r は \\n にそろえる", () => {
      expect(parsedData({ description: "上\r\n中\r下" })?.description).toBe("上\n中\n下");
    });

    test("\\r\\n は 1 文字として数える（3,000 文字ちょうどで通る）", () => {
      const description = `${"あ".repeat(2998)}\r\nい`;
      expect(parse({ description }).success).toBe(true);
    });

    test("NFC に正規化してから数える（結合文字 3,000 組は通り、3,001 組は断る）", () => {
      expect(parse({ description: "e\u0301".repeat(3000) }).success).toBe(true);
      expect(errorPaths({ description: "e\u0301".repeat(3001) })).toEqual(["description"]);
    });

    test.each([
      ["単独サロゲート", "a\udfffb"],
      ["RLO（U+202E）", "abc\u202edef"],
      ["NUL", "abc\u0000"],
      ["垂直タブ", "abc\u000bdef"],
      ["行区切り（U+2028）", "abc\u2028def"],
    ])("%s は断る", (_, description) => {
      expect(errorMessages({ description })).toEqual(["説明に使えない文字が含まれています"]);
    });

    test.each([
      ["ゼロ幅スペースと改行だけ", "\u200b\n\u200b"],
      ["全角空白とタブだけ", "\u3000\t\u3000"],
    ])("%s は「入力してください」で断る", (_, description) => {
      expect(errorMessages({ description })).toEqual(["説明を入力してください"]);
    });

    test("ZWJ の家族の絵文字は通る", () => {
      expect(parse({ description: `みんなで${FAMILY}` }).success).toBe(true);
    });
  });

  describe("ポイント", () => {
    test.each([1, 10000])("%i は通る", (rewardPoints) => {
      expect(parse({ rewardPoints }).success).toBe(true);
    });
    test.each([0, 10001, 1.5])("%d は断る", (rewardPoints) => {
      expect(errorPaths({ rewardPoints })).toEqual(["rewardPoints"]);
    });
    test("未入力は「ポイントを入力してください」", () => {
      expect(errorMessages({ rewardPoints: undefined })).toEqual(["ポイントを入力してください"]);
    });
  });

  describe("定員", () => {
    test.each([1, 500, null])("%s は通る", (capacity) => {
      expect(parse({ capacity }).success).toBe(true);
    });
    test.each([0, 501])("%i は断る", (capacity) => {
      expect(errorPaths({ capacity })).toEqual(["capacity"]);
    });
  });

  describe("締め切り日時", () => {
    test("UTC のミリ秒付きは通る", () => {
      expect(parse({ closesAt: "2026-12-31T09:00:00.000Z" }).success).toBe(true);
    });
    test("null（無期限）は通る", () => {
      expect(parse({ closesAt: null }).success).toBe(true);
    });
    test.each([
      ["ミリ秒なし", "2026-12-31T09:00:00Z"],
      ["+09:00 付き", "2026-12-31T18:00:00.000+09:00"],
      ["実在しない日付", "2026-02-30T09:00:00.000Z"],
    ])("%s は断る", (_, closesAt) => {
      expect(errorPaths({ closesAt })).toEqual(["closesAt"]);
    });
    test.each(["2000-01-01T00:00:00.000Z", "9999-12-31T23:59:59.999Z"])(
      "年が 2000〜9999 の %s は通る（いまより前かは API と画面で確かめる）",
      (closesAt) => {
        expect(parse({ closesAt }).success).toBe(true);
      },
    );
    test.each(["0000-01-01T00:00:00.000Z", "1999-12-31T23:59:59.999Z"])(
      "2000 年より前の %s は断る",
      (closesAt) => {
        expect(errorMessages({ closesAt })).toEqual(["締め切り日時は2000年以降にしてください"]);
      },
    );
    test("形式が違うときは、年のエラーを重ねて出さない", () => {
      expect(errorMessages({ closesAt: "1999-13-01T00:00:00.000Z" })).toEqual([
        "締め切り日時の形式が正しくありません",
      ]);
    });
  });

  describe("種類", () => {
    test.each(["growth", "contribution"])("%s は通る（成長は定員・締め切りなし）", (type) => {
      expect(parse({ type, capacity: null, closesAt: null }).success).toBe(true);
    });
    test.each([
      ["real（作成画面では選べない）", "real"],
      ["不正な値", "event"],
      ["未指定", undefined],
    ])("%s は断る", (_, type) => {
      expect(errorPaths({ type })).toEqual(["type"]);
    });
    test("成長で定員ありは、定員のエラーとして断る", () => {
      expect(errorPaths({ type: "growth", capacity: 3, closesAt: null })).toEqual(["capacity"]);
    });
    test("成長で締め切りありは、締め切りのエラーとして断る", () => {
      expect(errorPaths({ type: "growth", capacity: null })).toEqual(["closesAt"]);
    });
    test("成長で定員・締め切りの両方ありは、両方の項目のエラーになる", () => {
      expect(errorPaths({ type: "growth" })).toEqual(["capacity", "closesAt"]);
    });
    test("ほかの項目にエラーがあっても、成長の定員のエラーも出る", () => {
      expect(errorPaths({ type: "growth", title: "", closesAt: null })).toEqual([
        "title",
        "capacity",
      ]);
    });
  });

  // id や作成日時はサーバー側で決めるので、送られてきたら断る（strictObject）
  test.each(["id", "createdBy", "createdAt", "updatedAt"])("%s を送ると断る", (key) => {
    expect(parse({ [key]: "x" }).success).toBe(false);
  });
});

describe("updateTaskSchema", () => {
  const { type: _type, ...editable } = valid;

  test("type なしの入力は通る", () => {
    expect(updateTaskSchema.safeParse(editable).success).toBe(true);
  });

  // 種類は作成後に変えられないので、送られてきたら断る（strictObject）
  test("type を送ると断る", () => {
    const result = updateTaskSchema.safeParse({ ...editable, type: "contribution" });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({ code: "unrecognized_keys", keys: ["type"] }),
    );
  });

  // 成長タスクかどうかは DB に保存された種類で決まるので、ここでは定員・締め切りを断らない（API で確かめる）
  test("定員・締め切りありも通る", () => {
    expect(updateTaskSchema.safeParse(editable).data).toMatchObject({ capacity: 3 });
  });
  // 部分更新。送った項目だけが出力に入り、省いた項目は undefined としても生えない
  test("1 項目だけでも通り、出力には送った項目だけが入る", () => {
    const result = updateTaskSchema.safeParse({ title: " 新しい名前 " });
    expect(result.success).toBe(true);
    expect(result.data).toStrictEqual({ title: "新しい名前" });
  });

  test("何も送らない {} は断る", () => {
    const result = updateTaskSchema.safeParse({});
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toEqual([
      "変更する項目を1つ以上送ってください",
    ]);
  });

  test.each([
    { type: "growth" },
    { title: "x", type: "growth" },
    { foo: 1 },
    { title: "x", foo: 1 },
  ])("知らない項目（%o）は断る", (input) => {
    const result = updateTaskSchema.safeParse(input);
    expect(result.success).toBe(false);
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({ code: "unrecognized_keys" }),
    );
  });

  test.each(["capacity", "closesAt"])("%s は null（なしに戻す）を受け取る", (key) => {
    expect(updateTaskSchema.safeParse({ [key]: null }).data).toStrictEqual({ [key]: null });
  });

  test.each(["title", "description", "rewardPoints", "status"])("%s は null を断る", (key) => {
    expect(updateTaskSchema.safeParse({ [key]: null }).success).toBe(false);
  });

  test("1 項目だけでも、その項目の決まりは確かめる", () => {
    expect(updateTaskSchema.safeParse({ rewardPoints: 0 }).success).toBe(false);
    expect(updateTaskSchema.safeParse({ closesAt: "1999-12-31T23:59:59.999Z" }).success).toBe(
      false,
    );
  });
});

describe("memberTaskSchema", () => {
  const progress = {
    id: "p1",
    taskId: "t1",
    status: "submitted",
    releasedReason: null,
    createdAt: "2026-12-02T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
  };
  const task = {
    id: "t1",
    title: "部室の掃除",
    description: "机と床をきれいにする",
    rewardPoints: 10,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    status: "open",
    capacity: 5,
    closesAt: null,
    type: "contribution",
    submissionMethod: "discord",
    participantCount: 3,
    recruitmentStatus: "open",
    closedReasons: [],
    myProgress: progress,
  };

  test("追加の項目を含むタスクは通る", () => {
    expect(memberTaskSchema.safeParse(task).success).toBe(true);
  });

  test("myProgress は null でもよい", () => {
    expect(memberTaskSchema.safeParse({ ...task, myProgress: null }).success).toBe(true);
  });

  // 一覧・詳細では、外れた進捗は返さない（null にする）
  test("myProgress に released は入らない", () => {
    const released = { ...progress, status: "released", releasedReason: "member" };
    expect(memberTaskSchema.safeParse({ ...task, myProgress: released }).success).toBe(false);
  });

  test("知らない募集終了の理由は断る", () => {
    expect(memberTaskSchema.safeParse({ ...task, closedReasons: ["unknown"] }).success).toBe(false);
  });

  // 作成者が分かると誰が運営か分かるので、作成者の項目は返さない（#28 の 6 節）
  test("作成者（createdBy・creator）を渡されても、結果には含めない", () => {
    const parsed = memberTaskSchema.parse({
      ...task,
      createdBy: "u1",
      creator: { id: "u1", name: null, githubUsername: "admin", avatarUrl: null },
    });
    expect(parsed).not.toHaveProperty("createdBy");
    expect(parsed).not.toHaveProperty("creator");
  });
});

describe("closesAtPastIssues", () => {
  const now = new Date("2026-12-19T03:00:00.000Z");

  test("いまより後なら空", () => {
    expect(closesAtPastIssues({ closesAt: "2026-12-19T03:00:00.001Z" }, now)).toEqual([]);
  });
  test("null（無期限）なら空", () => {
    expect(closesAtPastIssues({ closesAt: null }, now)).toEqual([]);
  });
  test.each(["2026-12-19T03:00:00.000Z", "2026-12-18T03:00:00.000Z"])(
    "いまちょうど・いまより前（%s）は締め切りのエラー",
    (closesAt) => {
      expect(closesAtPastIssues({ closesAt }, now)).toEqual([
        {
          code: "custom",
          path: ["closesAt"],
          message: "締め切りは現在より後の日時にしてください",
        },
      ]);
    },
  );
});

describe("taskTextLength", () => {
  test.each([
    ["前後の空白は数えない", "  あい\u3000", 2],
    ["NFC にしてから数える", "e\u0301", 1],
    ["サロゲートペアは 1 文字", "\u{20bb7}", 1],
    ["ZWJ の家族の絵文字は 5 文字（コードポイント）", FAMILY, 5],
    ["\\r\\n は 1 文字", "あ\r\nい", 3],
  ])("%s", (_, value, expected) => {
    expect(taskTextLength(value)).toBe(expected);
  });
});

describe("sanitizeProfileName", () => {
  test("ふつうの名前はそのまま。前後の空白は取る", () => {
    expect(sanitizeProfileName("桃 太郎")).toBe("桃 太郎");
    expect(sanitizeProfileName("  Momo Taro \u3000")).toBe("Momo Taro");
  });

  test("制御文字・双方向制御文字を取り除く", () => {
    expect(sanitizeProfileName("\u202Eevil\u202C")).toBe("evil");
    expect(sanitizeProfileName("桃\u2067太\u2069郎\u200E\u200F\u061C")).toBe("桃太郎");
    expect(sanitizeProfileName("a\u0000b\u0007c\u007fd\u0085e")).toBe("abcde");
    expect(sanitizeProfileName("桃\n太\t郎\r")).toBe("桃太郎");
    expect(sanitizeProfileName("\u202A\u202B\u202C\u202D\u2066\u2068 桃 ")).toBe("桃");
  });

  test("空・空白だけ・見えない文字だけ・取り除いたら何も残らないなら null", () => {
    for (const name of [
      "",
      "   ",
      "\u3000",
      "\u200b",
      "\u200b\u200d\ufeff",
      "\u202E\u202C",
      "\n\t",
      "\u2800",
    ]) {
      expect(sanitizeProfileName(name), JSON.stringify(name)).toBeNull();
    }
  });

  test("単独サロゲートは取り除き、それしかなければ null", () => {
    expect(sanitizeProfileName("桃\uD800太\uDFFF郎")).toBe("桃太郎");
    expect(sanitizeProfileName("\uD83D")).toBeNull();
    expect(sanitizeProfileName(" \uDC00 ")).toBeNull();
    // ペアになったサロゲート（絵文字）は残す
    expect(sanitizeProfileName("桃\uD83C\uDF51")).toBe("桃\u{1F351}");
  });

  test("null・undefined は null", () => {
    expect(sanitizeProfileName(null)).toBeNull();
    expect(sanitizeProfileName(undefined)).toBeNull();
  });

  test("絵文字（ZWJ でつないだものも）は残す", () => {
    expect(sanitizeProfileName(`桃${FAMILY}`)).toBe(`桃${FAMILY}`);
  });
});

describe("deviceEncounterInputSchema", () => {
  const input = { peerBeaconId: "a1b2c3d4e5f6", ageSec: 12, rssi: -48, durationSec: 3 };
  const paths = (override: Record<string, unknown>) => {
    const result = deviceEncounterInputSchema.safeParse({ ...input, ...override });
    return result.success ? undefined : result.error.issues.map((issue) => issue.path[0]);
  };

  test("正しい入力は通る。rssi と durationSec は省ける", () => {
    expect(deviceEncounterInputSchema.safeParse(input).success).toBe(true);
    expect(
      deviceEncounterInputSchema.safeParse({ peerBeaconId: "a1b2c3d4e5f6", ageSec: 0 }).success,
    ).toBe(true);
  });

  test.each([
    ["大文字", "A1B2C3D4E5F6"],
    ["11 文字", "a1b2c3d4e5f"],
    ["13 文字", "a1b2c3d4e5f6a"],
    ["16 進でない文字", "a1b2c3d4e5fg"],
    ["コロン区切り", "a1:b2:c3:d4:e5"],
    ["数値", 123456789012],
  ])("peerBeaconId が %s なら断る", (_, peerBeaconId) => {
    expect(paths({ peerBeaconId })).toEqual(["peerBeaconId"]);
  });

  test("ageSec は 0 と 7 日ちょうどは通り、範囲の外と小数は断る", () => {
    expect(paths({ ageSec: ENCOUNTER_MAX_AGE_SEC })).toBeUndefined();
    expect(ENCOUNTER_MAX_AGE_SEC).toBe(604800);
    expect(paths({ ageSec: ENCOUNTER_MAX_AGE_SEC + 1 })).toEqual(["ageSec"]);
    expect(paths({ ageSec: -1 })).toEqual(["ageSec"]);
    expect(paths({ ageSec: 1.5 })).toEqual(["ageSec"]);
    expect(paths({ ageSec: "12" })).toEqual(["ageSec"]);
    expect(paths({ ageSec: undefined })).toEqual(["ageSec"]);
  });

  test("rssi は -127〜20、durationSec は 0〜86400 の整数", () => {
    expect(paths({ rssi: -127 })).toBeUndefined();
    expect(paths({ rssi: 20 })).toBeUndefined();
    expect(paths({ rssi: -128 })).toEqual(["rssi"]);
    expect(paths({ rssi: 21 })).toEqual(["rssi"]);
    expect(paths({ durationSec: 86400 })).toBeUndefined();
    expect(paths({ durationSec: 86401 })).toEqual(["durationSec"]);
    expect(paths({ durationSec: -1 })).toEqual(["durationSec"]);
    expect(paths({ rssi: null })).toEqual(["rssi"]);
  });

  test("知らない項目は断る", () => {
    expect(deviceEncounterInputSchema.safeParse({ ...input, userId: "x" }).success).toBe(false);
  });
});

describe("deviceEncounterResponseSchema", () => {
  test("recorded・duplicate は peerName を持ち、ignored は理由を持つ", () => {
    expect(
      deviceEncounterResponseSchema.parse({ ok: true, result: "recorded", peerName: "もも" }),
    ).toEqual({ ok: true, result: "recorded", peerName: "もも" });
    // ignored に peerName が混ざっても応答には出さない
    expect(
      deviceEncounterResponseSchema.parse({
        ok: true,
        result: "ignored",
        reason: "unknown_peer",
        peerName: "もも",
      }),
    ).toEqual({ ok: true, result: "ignored", reason: "unknown_peer" });
    expect(
      deviceEncounterResponseSchema.safeParse({ ok: true, result: "ignored", reason: "other" })
        .success,
    ).toBe(false);
  });
});

describe("createDeviceSchema", () => {
  const paths = (label: unknown) => {
    const result = createDeviceSchema.safeParse({ label });
    return result.success ? undefined : result.error.issues.map((issue) => issue.path[0]);
  };

  test("30 文字は通り、31 文字は断る。前後の空白は取る", () => {
    expect(paths("あ".repeat(30))).toBeUndefined();
    expect(paths("あ".repeat(31))).toEqual(["label"]);
    expect(createDeviceSchema.parse({ label: "  StickC 1 号機  " }).label).toBe("StickC 1 号機");
  });

  test.each([
    ["空", ""],
    ["空白だけ", "   "],
    ["改行", "a\nb"],
    ["双方向制御文字", "a\u202eb"],
    ["数値", 1],
  ])("%s は断る", (_, label) => {
    expect(paths(label)).toEqual(["label"]);
  });

  test("知らない項目は断る", () => {
    expect(createDeviceSchema.safeParse({ label: "a", beaconId: "a1b2c3d4e5f6" }).success).toBe(
      false,
    );
  });
});

describe("assignDeviceSchema", () => {
  test("ID の形の文字列と null は通る", () => {
    expect(
      assignDeviceSchema.safeParse({ userId: "00000000-0000-4000-8000-000000000000" }).success,
    ).toBe(true);
    expect(assignDeviceSchema.safeParse({ userId: null }).success).toBe(true);
  });

  test.each([
    ["空", ""],
    ["パスの区切り", "../x"],
    ["65 文字", "a".repeat(65)],
    ["省略", undefined],
  ])("userId が %s なら断る", (_, userId) => {
    expect(assignDeviceSchema.safeParse({ userId }).success).toBe(false);
  });
});

describe("encounterGrantsQuerySchema", () => {
  test("after は省けて、カーソルの形でなければ断る", () => {
    expect(encounterGrantsQuerySchema.safeParse({}).success).toBe(true);
    expect(
      encounterGrantsQuerySchema.safeParse({ after: "2026-12-19T09:30:00.000Z_abc" }).success,
    ).toBe(true);
    expect(encounterGrantsQuerySchema.safeParse({ after: "2026-12-19" }).success).toBe(false);
    expect(
      encounterGrantsQuerySchema.safeParse({ after: "2026-02-30T09:30:00.000Z_abc" }).success,
    ).toBe(false);
  });
});

describe("獲得の行の理由", () => {
  const user = { id: "u1", githubUsername: "u", name: null, avatarUrl: null };
  const row = {
    id: "e1",
    taskId: "t1",
    taskTitle: "t",
    points: 10,
    createdAt: "2026-12-19T09:30:00.000Z",
  };

  test("taskId は省けず、タスクに結び付かない行では null", () => {
    const { taskId: _, ...without } = row;
    for (const schema of [publicHistoryItemSchema, timelineItemSchema]) {
      expect(schema.safeParse({ ...row, user, reason: "encounter", taskId: null }).success).toBe(
        true,
      );
      expect(schema.safeParse({ ...without, user, reason: "task" }).success).toBe(false);
    }
  });

  test("タイムラインと公開の履歴は task と encounter だけを通す", () => {
    for (const reason of ["task", "encounter"]) {
      expect(timelineItemSchema.safeParse({ ...row, user, reason }).success).toBe(true);
      expect(publicHistoryItemSchema.safeParse({ ...row, reason }).success).toBe(true);
    }
    for (const reason of ["reversal", "adjustment", undefined]) {
      expect(timelineItemSchema.safeParse({ ...row, user, reason }).success).toBe(false);
      expect(publicHistoryItemSchema.safeParse({ ...row, reason }).success).toBe(false);
    }
  });

  test("本人の履歴の reversedReason は、取り消した付与の理由（task・encounter）か null だけを通し、省けない", () => {
    const mine = { ...row, reason: "reversal", reversed: false, reversesEntryId: "g1" };
    for (const reversedReason of ["task", "encounter", null]) {
      expect(myHistoryItemSchema.safeParse({ ...mine, reversedReason }).success).toBe(true);
    }
    for (const reversedReason of ["reversal", "adjustment", undefined]) {
      expect(myHistoryItemSchema.safeParse({ ...mine, reversedReason }).success).toBe(false);
    }
  });
});
