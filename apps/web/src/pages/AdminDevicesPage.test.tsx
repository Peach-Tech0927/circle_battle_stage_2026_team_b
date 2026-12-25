import type { AdminDevice, AdminMember } from "@app/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { callsTo, deferred, me, mockApi, publicUser, renderApp } from "../../test/fake-api";
import { describedText, findResult } from "../../test/result";

// 運営のデバイスの画面（/admin/devices）。登録（鍵の表示）・割り当て・無効化と有効化。運営のホームの入口も確かめる。

const admin = { ...me, isAdmin: true };

const member = (id: string, name: string, overrides: Partial<AdminMember> = {}): AdminMember => ({
  id,
  githubUsername: `${id}-gh`,
  name,
  avatarUrl: null,
  isAdmin: false,
  isConfiguredAdmin: false,
  disabledAt: null,
  ...overrides,
});

const momo = member("u-momo", "もも");
const ringo = member("u-ringo", "りんご");
const kaki = member("u-kaki", "かき", { disabledAt: "2026-12-10T00:00:00.000Z" });

function device(id: string, label: string, overrides: Partial<AdminDevice> = {}): AdminDevice {
  return {
    id,
    label,
    beaconId: "a1b2c3d4e5f6",
    status: "active",
    owner: null,
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
    ...overrides,
  };
}

/** 一覧を返す API。devices.current は呼ばれた時点の値を返す */
function serve(devices: { current: AdminDevice[] }, members: AdminMember[] = [momo, ringo, kaki]) {
  return {
    "GET /api/auth/me": () => Response.json({ user: admin }),
    "GET /api/admin/devices": () => Response.json({ items: devices.current }),
    "GET /api/admin/members": () => Response.json({ items: members }),
  };
}

/** そのデバイスの行（li） */
async function rowOf(label: string): Promise<HTMLElement> {
  const list = await screen.findByRole("list", { name: "デバイスの一覧" });
  const li = within(list).getByText(label).closest("li");
  if (!li) throw new Error(`${label} の行がありません`);
  return li;
}

test("運営のホームに、デバイスと出会いの画面への入口を出す", async () => {
  mockApi({ "GET /api/auth/me": () => Response.json({ user: admin }) });
  renderApp("/admin");
  expect((await screen.findByRole("link", { name: "デバイスを見る" })).getAttribute("href")).toBe(
    "/admin/devices",
  );
  expect(screen.getByRole("link", { name: "出会いを見る" }).getAttribute("href")).toBe(
    "/admin/encounters",
  );
});

test("デバイスの名前・状態・ID・持ち主を出す。持ち主の選択肢は無効でないメンバーと「（なし）」", async () => {
  mockApi(
    serve({
      current: [
        device("d1", "StickC 1 号機", { owner: publicUser("u-momo", "もも") }),
        device("d2", "ラズピコ 1 号機", { beaconId: "0f9e8d7c6b5a", status: "disabled" }),
      ],
    }),
  );
  renderApp("/admin/devices");

  expect(await screen.findByRole("heading", { name: "デバイス（2 台）" })).toBeTruthy();
  const stick = await rowOf("StickC 1 号機");
  expect(within(stick).getByText("使える")).toBeTruthy();
  expect(within(stick).getByText("a1b2c3d4e5f6")).toBeTruthy();
  // 行ごとに同じ「持ち主」が並ぶので、どのデバイスの欄かも名前に入れる
  const select = within(stick).getByRole("combobox", { name: "持ち主（StickC 1 号機）" });
  expect(select).toHaveProperty("value", "u-momo");
  const options = within(select)
    .getAllByRole("option")
    .map((option) => option.textContent);
  expect(options).toEqual(["（なし）", "もも", "りんご"]);
  expect(
    within(stick).getByRole("button", { name: "無効にする（「StickC 1 号機」）" }),
  ).toBeTruthy();

  const pico = await rowOf("ラズピコ 1 号機");
  expect(within(pico).getByText("無効")).toBeTruthy();
  expect(within(pico).getByRole("combobox", { name: "持ち主（ラズピコ 1 号機）" })).toHaveProperty(
    "value",
    "",
  );
  expect(
    within(pico).getByRole("button", { name: "有効に戻す（「ラズピコ 1 号機」）" }),
  ).toBeTruthy();
});

test("いまの持ち主が無効なメンバーなら、選べない形で選択肢に残す", async () => {
  mockApi(
    serve({ current: [device("d1", "StickC 1 号機", { owner: publicUser("u-kaki", "かき") })] }),
  );
  renderApp("/admin/devices");

  const select = within(await rowOf("StickC 1 号機")).getByRole("combobox");
  expect(select).toHaveProperty("value", "u-kaki");
  const option = within(select).getByRole("option", { name: "かき（無効）" });
  expect(option).toHaveProperty("disabled", true);
});

test("デバイスが 1 台も無ければ、そう書く", async () => {
  mockApi(serve({ current: [] }));
  renderApp("/admin/devices");
  expect(await screen.findByText("まだデバイスがありません。")).toBeTruthy();
});

test("名前が空のまま登録すると、送らずに欄の下へエラーを出し、欄へフォーカスを移す", async () => {
  const fetchMock = mockApi(serve({ current: [] }));
  renderApp("/admin/devices");

  const input = await screen.findByLabelText(/名前/);
  await userEvent.click(screen.getByRole("button", { name: "登録する" }));

  expect(input.getAttribute("aria-invalid")).toBe("true");
  const described = (input.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
  expect(described).toContain("名前を入力してください");
  expect(document.activeElement).toBe(input);
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);

  // 直しはじめたらエラーを消す
  await userEvent.type(input, "S");
  expect(input.getAttribute("aria-invalid")).toBeNull();
});

test("登録したら、デバイスの ID と鍵を今だけ出してフォーカスを移し、一覧を読み直して欄を空にする", async () => {
  const devices = { current: [] as AdminDevice[] };
  const created = device("d1", "StickC 1 号機");
  const fetchMock = mockApi({
    ...serve(devices),
    "POST /api/admin/devices": () => {
      devices.current = [created];
      return Response.json({ ok: true, device: created, apiKey: "Zk3v-key-xyz" }, { status: 201 });
    },
  });
  renderApp("/admin/devices");

  const input = await screen.findByLabelText(/名前/);
  await userEvent.type(input, "StickC 1 号機");
  await userEvent.click(screen.getByRole("button", { name: "登録する" }));

  const title = await screen.findByText("登録しました");
  expect(
    screen.getByText(
      "鍵が表示されるのは今だけです。ファームウェアの設定に書き写してください。このページを離れたり読み込み直したりすると、もう表示できません。",
    ),
  ).toBeTruthy();
  expect(screen.getByText("Zk3v-key-xyz")).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(title.closest("[tabindex='-1']")));
  expect(input).toHaveProperty("value", "");
  expect(await rowOf("StickC 1 号機")).toBeTruthy();
  expect(callsTo(fetchMock, "/api/admin/devices").length).toBeGreaterThanOrEqual(2);
  // 送った本文
  const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
  expect(JSON.parse(String(post?.[1]?.body))).toEqual({ label: "StickC 1 号機" });
});

test("API が名前のエラーを返したら、欄の下に出す", async () => {
  mockApi({
    ...serve({ current: [] }),
    "POST /api/admin/devices": () =>
      Response.json(
        {
          ok: false,
          error: "invalid_input",
          issues: [
            { code: "custom", path: ["label"], message: "名前に使えない文字が含まれています" },
          ],
        },
        { status: 400 },
      ),
  });
  renderApp("/admin/devices");

  const input = await screen.findByLabelText(/名前/);
  await userEvent.type(input, "StickC");
  await userEvent.click(screen.getByRole("button", { name: "登録する" }));
  expect(await screen.findByText("＊名前に使えない文字が含まれています")).toBeTruthy();
  expect(input.getAttribute("aria-invalid")).toBe("true");
});

test("登録が通信やサーバーの問題で失敗したら、鍵を受け取れなかったときの立て直し方も書き、一覧を読み直す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const fetchMock = mockApi({
    ...serve({ current: [] }),
    "POST /api/admin/devices": () =>
      Response.json({ ok: false, error: "internal_server_error" }, { status: 500 }),
  });
  renderApp("/admin/devices");

  await userEvent.type(await screen.findByLabelText(/名前/), "StickC");
  await userEvent.click(screen.getByRole("button", { name: "登録する" }));
  // 結果の囲みにフォーカスが移る（findResult が確かめる）
  const result = await findResult("デバイスを登録できませんでした");
  expect(describedText(result)).toContain("無効にしてから登録し直してください");
  // 登録だけ済んでいれば、鍵の分からないデバイスが一覧に出るよう読み直す
  const gets = () =>
    fetchMock.mock.calls.filter(
      ([input, init]) => String(input).endsWith("/api/admin/devices") && init?.method !== "POST",
    );
  await waitFor(() => expect(gets()).toHaveLength(2));
});

test("登録が 429（操作が多すぎる）なら、少し待つよう案内し、鍵を受け取れなかったときの案内は出さず読み直さない", async () => {
  const fetchMock = mockApi({
    ...serve({ current: [] }),
    "POST /api/admin/devices": () =>
      Response.json({ ok: false, error: "rate_limited" }, { status: 429 }),
  });
  renderApp("/admin/devices");

  await userEvent.type(await screen.findByLabelText(/名前/), "StickC");
  await userEvent.click(screen.getByRole("button", { name: "登録する" }));
  const result = await findResult("デバイスを登録できませんでした");
  expect(describedText(result)).toBe("操作が多すぎます。少し待ってからもう一度お試しください。");
  const gets = fetchMock.mock.calls.filter(
    ([input, init]) => String(input).endsWith("/api/admin/devices") && init?.method !== "POST",
  );
  expect(gets).toHaveLength(1);
});

test("登録が 401 なら、ログインし直す案内を出す", async () => {
  mockApi({
    ...serve({ current: [] }),
    "POST /api/admin/devices": () =>
      Response.json({ ok: false, error: "unauthorized" }, { status: 401 }),
  });
  renderApp("/admin/devices");
  await userEvent.type(await screen.findByLabelText(/名前/), "StickC");
  await userEvent.click(screen.getByRole("button", { name: "登録する" }));
  expect(await screen.findByRole("button", { name: "ログインし直す" })).toBeTruthy();
});

test("登録の応答を待つあいだは「登録中…」にし、もう一度押しても送らない", async () => {
  const pending = deferred<Response>();
  const fetchMock = mockApi({
    ...serve({ current: [] }),
    "POST /api/admin/devices": () => pending.promise,
  });
  renderApp("/admin/devices");
  await userEvent.type(await screen.findByLabelText(/名前/), "StickC");
  await userEvent.dblClick(screen.getByRole("button", { name: "登録する" }));

  const button = screen.getByRole("button", { name: "登録中…" });
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  pending.resolve(
    Response.json({ ok: true, device: device("d1", "StickC"), apiKey: "k" }, { status: 201 }),
  );
  expect(await screen.findByText("登録しました")).toBeTruthy();
});

test("持ち主を選んで割り当てると、その行に結果を出す。（なし）を選ぶと外す", async () => {
  const devices = { current: [device("d1", "StickC 1 号機")] };
  const bodies: unknown[] = [];
  mockApi({
    ...serve(devices),
    "POST /api/admin/devices/d1/assign": () => {
      // 本文は fetch の呼び出しから読むので、ここでは応答だけを返す
      const owner = bodies.length === 0 ? publicUser("u-ringo", "りんご") : null;
      bodies.push(owner);
      devices.current = [device("d1", "StickC 1 号機", { owner })];
      return Response.json({ ok: true, device: devices.current[0] });
    },
  });
  renderApp("/admin/devices");

  const row = await rowOf("StickC 1 号機");
  await userEvent.selectOptions(within(row).getByRole("combobox"), "りんご");
  await userEvent.click(within(row).getByRole("button", { name: "割り当てる" }));
  expect(await within(row).findByText("割り当てました")).toBeTruthy();
  expect(within(row).getByText("「StickC 1 号機」を りんご さんに割り当てました。")).toBeTruthy();
  expect(within(row).getByRole("combobox")).toHaveProperty("value", "u-ringo");

  await userEvent.selectOptions(within(row).getByRole("combobox"), "（なし）");
  await userEvent.click(within(row).getByRole("button", { name: "割り当てる" }));
  expect(await within(row).findByText("持ち主を外しました")).toBeTruthy();

  const posts = vi
    .mocked(globalThis.fetch)
    .mock.calls.filter(([, init]) => init?.method === "POST")
    .map(([, init]) => JSON.parse(String(init?.body)));
  expect(posts).toEqual([{ userId: "u-ringo" }, { userId: null }]);
});

test("割り当てが 429（操作が多すぎる）なら、その行に少し待つよう案内を出す", async () => {
  mockApi({
    ...serve({ current: [device("d2", "ラズピコ 1 号機", { beaconId: "0f9e8d7c6b5a" })] }),
    "POST /api/admin/devices/d2/assign": () =>
      Response.json({ ok: false, error: "rate_limited" }, { status: 429 }),
  });
  renderApp("/admin/devices");

  const pico = await rowOf("ラズピコ 1 号機");
  await userEvent.selectOptions(within(pico).getByRole("combobox"), "もも");
  await userEvent.click(within(pico).getByRole("button", { name: "割り当てる" }));
  const result = await findResult("割り当てられませんでした");
  expect(pico.contains(result)).toBe(true);
  expect(describedText(result)).toBe("操作が多すぎます。少し待ってからもう一度お試しください。");
});

test("その人がもう別のデバイスを持っていて断られたら、その行に理由を出し、フォーカスを移す", async () => {
  mockApi({
    ...serve({
      current: [
        device("d1", "StickC 1 号機", { owner: publicUser("u-momo", "もも") }),
        device("d2", "ラズピコ 1 号機", { beaconId: "0f9e8d7c6b5a" }),
      ],
    }),
    "POST /api/admin/devices/d2/assign": () =>
      Response.json({ ok: false, error: "already_has_device" }, { status: 409 }),
  });
  renderApp("/admin/devices");

  const pico = await rowOf("ラズピコ 1 号機");
  await userEvent.selectOptions(within(pico).getByRole("combobox"), "もも");
  await userEvent.click(within(pico).getByRole("button", { name: "割り当てる" }));

  // 結果の囲みにフォーカスが移る（findResult が確かめる）
  const result = await findResult("割り当てられませんでした");
  expect(pico.contains(result)).toBe(true);
  expect(describedText(result)).toContain("もう別のデバイスを持っています");
  // ほかの行には出さない
  expect(
    within(await rowOf("StickC 1 号機")).queryByRole("group", { name: "割り当てられませんでした" }),
  ).toBeNull();
});

test("無効にするときは行の中で確認し、有効に戻すのは確認なしで送る", async () => {
  const devices = { current: [device("d1", "StickC 1 号機")] };
  const fetchMock = mockApi({
    ...serve(devices),
    "POST /api/admin/devices/d1/disable": () => {
      devices.current = [device("d1", "StickC 1 号機", { status: "disabled" })];
      return Response.json({ ok: true, device: devices.current[0] });
    },
    "POST /api/admin/devices/d1/enable": () => {
      devices.current = [device("d1", "StickC 1 号機")];
      return Response.json({ ok: true, device: devices.current[0] });
    },
  });
  renderApp("/admin/devices");

  const row = await rowOf("StickC 1 号機");
  await userEvent.click(
    within(row).getByRole("button", { name: "無効にする（「StickC 1 号機」）" }),
  );
  const confirm = within(row).getByRole("group", { name: "「StickC 1 号機」を無効にしますか？" });
  expect(document.activeElement?.textContent).toBe("「StickC 1 号機」を無効にしますか？");
  // 確認のあいだは、割り当ても押せない
  expect(
    within(row).getByRole("button", { name: "割り当てる" }).getAttribute("aria-disabled"),
  ).toBe("true");
  expect(callsTo(fetchMock, "/api/admin/devices/d1/disable")).toHaveLength(0);
  await userEvent.click(within(confirm).getByRole("button", { name: "無効化を確定する" }));

  expect(await screen.findByText("デバイスを無効にしました")).toBeTruthy();
  await waitFor(async () =>
    expect(within(await rowOf("StickC 1 号機")).getByText("無効")).toBeTruthy(),
  );

  await userEvent.click(
    within(await rowOf("StickC 1 号機")).getByRole("button", {
      name: "有効に戻す（「StickC 1 号機」）",
    }),
  );
  expect(await screen.findByText("「StickC 1 号機」を有効に戻しました。")).toBeTruthy();
  expect(callsTo(fetchMock, "/api/admin/devices/d1/enable")).toHaveLength(1);
});

test("選んだ持ち主がいまの持ち主と同じなら、「割り当てる」は押せない状態にして理由を添え、押しても送らない", async () => {
  const fetchMock = mockApi(
    serve({ current: [device("d1", "StickC 1 号機", { owner: publicUser("u-momo", "もも") })] }),
  );
  renderApp("/admin/devices");
  const row = await rowOf("StickC 1 号機");
  const button = within(row).getByRole("button", { name: "割り当てる" });

  // 開いたときは、いまの持ち主が選ばれている
  expect(button.getAttribute("aria-disabled")).toBe("true");
  const reason = document.getElementById(button.getAttribute("aria-describedby") ?? "");
  expect(reason?.textContent).toBe("いまの持ち主と同じです。別の持ち主を選ぶと割り当てられます。");
  // フォーカスは届くが、押しても送らない
  button.focus();
  expect(document.activeElement).toBe(button);
  await userEvent.click(button);
  expect(callsTo(fetchMock, "/api/admin/devices/d1/assign")).toHaveLength(0);

  // 別の人を選ぶと押せる。同じ人に戻すと、また押せない
  await userEvent.selectOptions(within(row).getByRole("combobox"), "りんご");
  expect(button.getAttribute("aria-disabled")).toBe("false");
  expect(button.getAttribute("aria-describedby")).toBeNull();
  await userEvent.selectOptions(within(row).getByRole("combobox"), "もも");
  expect(button.getAttribute("aria-disabled")).toBe("true");
});

test("選んでいたメンバーが読み直しで選択肢から消えたら（無効になった）、選択をいまの持ち主に戻し、その人には送らない", async () => {
  const devices = {
    current: [
      device("d1", "StickC 1 号機"),
      device("d2", "ラズピコ 1 号機", { beaconId: "0f9e8d7c6b5a", status: "disabled" }),
    ],
  };
  const members = { current: [momo, ringo] };
  const fetchMock = mockApi({
    ...serve(devices),
    "GET /api/admin/members": () => Response.json({ items: members.current }),
    "POST /api/admin/devices/d2/enable": () => {
      devices.current = [device("d1", "StickC 1 号機"), device("d2", "ラズピコ 1 号機")];
      // あいだに、ほかの運営がりんごを無効にした
      members.current = [momo, { ...ringo, disabledAt: "2026-12-19T00:00:00.000Z" }];
      return Response.json({ ok: true, device: devices.current[1] });
    },
  });
  renderApp("/admin/devices");

  const stick = await rowOf("StickC 1 号機");
  const select = within(stick).getByRole("combobox");
  await userEvent.selectOptions(select, "りんご");
  expect(select).toHaveProperty("value", "u-ringo");

  // 別の行の操作で一覧を読み直す
  await userEvent.click(
    within(await rowOf("ラズピコ 1 号機")).getByRole("button", {
      name: "有効に戻す（「ラズピコ 1 号機」）",
    }),
  );
  await screen.findByText("「ラズピコ 1 号機」を有効に戻しました。");
  await waitFor(() => expect(within(select).queryByRole("option", { name: "りんご" })).toBeNull());
  // 表示と送る値をそろえ、いまの持ち主（なし）に戻す
  expect(select).toHaveProperty("value", "");
  const button = within(stick).getByRole("button", { name: "割り当てる" });
  expect(button.getAttribute("aria-disabled")).toBe("true");
  await userEvent.click(button);
  expect(callsTo(fetchMock, "/api/admin/devices/d1/assign")).toHaveLength(0);
});
