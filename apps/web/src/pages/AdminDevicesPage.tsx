import {
  type AdminCreateDeviceResponse,
  type AdminDevice,
  type AdminMember,
  DEVICE_LABEL_MAX,
  adminCreateDeviceResponseSchema,
  adminDeviceActionResponseSchema,
  adminDevicesResponseSchema,
  adminMembersResponseSchema,
  createDeviceSchema,
} from "@app/shared";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { client, RATE_LIMITED_MESSAGE, responseError } from "../api";
import { ActionResult, type ActionResultValue } from "../components/ActionResult";
import { Badge } from "../components/Badge";
import { Button, focusRing } from "../components/Button";
import { Card } from "../components/Card";
import { Field, describedBy } from "../components/FormField";
import { borderFor, inputClass } from "../components/formStyles";
import { RemainingCount } from "../components/RemainingCount";
import { LoadError, Loading } from "../components/LoadState";
import { Notice } from "../components/Notice";
import { PageTitle } from "../components/PageTitle";
import { displayName } from "../format";
import {
  ActionButton,
  RowConfirm,
  type RowActions,
  useAdminAction,
  useLatestLoad,
} from "./adminApproval";

// 運営のデバイスの画面（/admin/devices）。名札デバイスの登録・メンバーへの割り当て・無効化と有効化。
// 登録したときにだけ鍵を表示する。鍵はこの画面の state にだけ持ち、localStorage などには保存しない。

type Lists = { devices: AdminDevice[]; members: AdminMember[] };

/** デバイスと、持ち主の選択肢にするメンバーを、同時に読む */
async function fetchLists(): Promise<Lists> {
  const [devicesRes, membersRes] = await Promise.all([
    client.api.admin.devices.$get(),
    client.api.admin.members.$get(),
  ]);
  // どちらかが 401 なら、ログインし直す案内を出せるよう UnauthorizedError にする（401 は型に出てこないので number で見る）
  const failed: number[] = [devicesRes, membersRes]
    .filter((res) => !res.ok)
    .map((res) => res.status);
  if (failed.length > 0) throw responseError(failed.includes(401) ? 401 : failed[0]!);
  return {
    devices: adminDevicesResponseSchema.parse(await devicesRes.json()).items,
    members: adminMembersResponseSchema.parse(await membersRes.json()).items,
  };
}

const FAILED_MESSAGE = "処理に失敗しました。もう一度お試しください。";

/** API が返した error の本文を読む。読めなければ undefined */
async function errorOf(res: Response): Promise<string | undefined> {
  const body: unknown = await res.json().catch(() => null);
  return body && typeof body === "object" && "error" in body && typeof body.error === "string"
    ? body.error
    : undefined;
}

/** 割り当てが断られたときの文。404・409 は一覧を読み直すので、そのことも書く */
function assignFailureMessage(status: number, error: string | undefined): string {
  switch (error) {
    case "already_has_device":
      return "このメンバーは、もう別のデバイスを持っています。1 人が持てるのは 1 台までです。先にそちらのデバイスの持ち主を外してください。";
    case "member_disabled":
      return "このメンバーは無効になっているので、割り当てられません。最新の一覧を読み込み直しました。";
    case "member_not_found":
      return "このメンバーが見つかりませんでした。最新の一覧を読み込み直しました。";
  }
  // 書き込みのレート制限（apps/api/src/rate-limit.ts）。割り当ては行われていない
  if (status === 429) return RATE_LIMITED_MESSAGE;
  if (status === 404) return "デバイスが見つかりませんでした。最新の一覧を読み込み直しました。";
  if (status === 403) return "この操作は運営のみ利用できます。";
  return FAILED_MESSAGE;
}

export function AdminDevicesPage() {
  const { state, setState, reload } = useLatestLoad(fetchLists);
  const { result, ...adminActions } = useAdminAction(() => reload());

  /** 割り当ての結果。押した行の中に出す（断られた理由を、その行に出すため） */
  const [assignResult, setAssignResult] = useState<{
    deviceId: string;
    result: ActionResultValue;
  } | null>(null);
  /** 割り当ての応答を待っているデバイス */
  const [assigningId, setAssigningId] = useState<string | null>(null);
  // 同じ描画のうちに 2 回押されても止められるよう、state ではなく ref で見る
  const assigning = useRef(false);

  // 割り当てと、無効化・有効化を重ねて送らないよう、どちらかを待っているあいだは両方とも押せない状態にする
  const actions: RowActions = {
    ...adminActions,
    locked: adminActions.locked || assigningId !== null,
    request: (target, opener) => {
      if (assigning.current) return;
      setAssignResult(null);
      adminActions.request(target, opener);
    },
  };

  async function assign(device: AdminDevice, userId: string | null) {
    if (assigning.current || adminActions.locked) return;
    assigning.current = true;
    setAssigningId(device.id);
    setAssignResult(null);
    adminActions.clearResult();
    const show = (value: ActionResultValue) =>
      setAssignResult({ deviceId: device.id, result: value });
    try {
      const res = await client.api.admin.devices[":deviceId"].assign.$post({
        param: { deviceId: device.id },
        json: { userId },
      });
      if (res.ok) {
        const updated = adminDeviceActionResponseSchema.parse(await res.json()).device;
        // 読み直しを待たずに、その行の持ち主を変える
        setState((current) =>
          current.status === "ready"
            ? {
                status: "ready",
                data: {
                  ...current.data,
                  devices: current.data.devices.map((item) =>
                    item.id === updated.id ? updated : item,
                  ),
                },
              }
            : current,
        );
        show(
          updated.owner === null
            ? {
                kind: "success",
                title: "持ち主を外しました",
                message: `「${updated.label}」の持ち主を外しました。`,
              }
            : {
                kind: "success",
                title: "割り当てました",
                message: `「${updated.label}」を ${displayName(updated.owner)} さんに割り当てました。`,
              },
        );
        reload();
        return;
      }
      // 権限チェックが返す 401・403 は、ルートの型に出てこないので、number に広げて見る
      const status: number = res.status;
      if (status === 401) {
        show({ kind: "unauthorized" });
        return;
      }
      show({
        kind: "error",
        title: "割り当てられませんでした",
        message: assignFailureMessage(status, await errorOf(res)),
      });
      // デバイス・メンバーの状態が変わっていたので、最新の一覧に合わせる
      if (status === 404 || status === 409) reload();
    } catch (e) {
      console.error("デバイスの割り当てに失敗しました", e);
      show({ kind: "error", title: "割り当てられませんでした", message: FAILED_MESSAGE });
    } finally {
      assigning.current = false;
      setAssigningId(null);
    }
  }

  return (
    <>
      <PageTitle title="デバイス">名札デバイスを登録し、メンバーに割り当てます。</PageTitle>

      <DeviceCreateForm onCreated={reload} />

      <ActionResult result={result} />

      {state.status === "loading" && <Loading />}
      {/* 401 なら、ほかの画面と同じくログインし直す案内になる */}
      {state.status === "error" && (
        <LoadError title="一覧を読み込めませんでした" reason={state.reason} onRetry={reload} />
      )}

      {state.status === "ready" && (
        <Card title={`デバイス（${state.data.devices.length} 台）`}>
          {state.data.devices.length === 0 ? (
            <p className="text-ink-muted">まだデバイスがありません。</p>
          ) : (
            <ul aria-label="デバイスの一覧" className="flex w-full flex-col gap-3">
              {state.data.devices.map((device) => (
                <DeviceRow
                  key={device.id}
                  device={device}
                  members={state.data.members}
                  actions={actions}
                  assigning={assigningId === device.id}
                  assignResult={assignResult?.deviceId === device.id ? assignResult.result : null}
                  onAssign={(userId) => void assign(device, userId)}
                />
              ))}
            </ul>
          )}
        </Card>
      )}
    </>
  );
}

/** 登録した直後の、デバイスの ID と鍵 */
type Created = Pick<AdminCreateDeviceResponse, "device" | "apiKey">;

/**
 * 登録の欄と、登録した直後だけ出す鍵の表示。
 * 鍵の表示は、このページを離れるか、次の登録に成功するまで残す（次の登録に失敗したときは、書き写す前の鍵を消さない）
 */
function DeviceCreateForm({ onCreated }: { onCreated: () => void }) {
  const id = useId();
  const inputId = `${id}-label`;
  const input = useRef<HTMLInputElement>(null);
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);
  // 同じ描画のうちに 2 回押されても、重ねて登録しない
  const sendingRef = useRef(false);
  const [created, setCreated] = useState<Created | null>(null);
  const [failure, setFailure] = useState<ActionResultValue | null>(null);

  /** 項目のエラーを出し、その欄へフォーカスを移す（送信ボタンに残すと、どこを直せばよいか伝わらないため） */
  function showFieldError(message: string) {
    setError(message);
    input.current?.focus();
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (sendingRef.current) return;
    setFailure(null);
    // 決まりは API と同じスキーマで先に確かめる
    const parsed = createDeviceSchema.safeParse({ label });
    if (!parsed.success) {
      showFieldError(parsed.error.issues[0]?.message ?? "名前を入力してください");
      return;
    }

    // 送った時点の名前。応答を待つあいだに書き換えられたら、成功しても欄を空に戻さない
    const sent = label;
    sendingRef.current = true;
    setSending(true);
    setError(undefined);
    try {
      const res = await client.api.admin.devices.$post({ json: parsed.data });
      if (res.status === 201) {
        const body = adminCreateDeviceResponseSchema.parse(await res.json());
        setCreated({ device: body.device, apiKey: body.apiKey });
        setLabel((current) => (current === sent ? "" : current));
        onCreated();
        return;
      }
      if (res.status === 400) {
        const body = await res.json();
        const issue = "issues" in body ? body.issues.find((i) => i.path[0] === "label") : undefined;
        if (issue) {
          showFieldError(issue.message);
          return;
        }
        console.error("入力欄に結び付かないエラーが返りました", body);
        setFailure({
          kind: "error",
          title: "デバイスを登録できませんでした",
          message: FAILED_MESSAGE,
        });
        return;
      }
      // 権限チェック（requireAdmin）が返す 401・403 は、ルートの型に出てこないので、number に広げて見る
      const status: number = res.status;
      if (status === 401) {
        setFailure({ kind: "unauthorized" });
        return;
      }
      if (status === 403) {
        setFailure({
          kind: "error",
          title: "デバイスを登録できませんでした",
          message: "この操作は運営のみ利用できます。",
        });
        return;
      }
      // 書き込みのレート制限（apps/api/src/rate-limit.ts）。ルートより前で断るので、登録はされていない。
      // 下の「登録だけ済んだかもしれない」の案内は出さず、一覧も読み直さない
      if (status === 429) {
        setFailure({
          kind: "error",
          title: "デバイスを登録できませんでした",
          message: RATE_LIMITED_MESSAGE,
        });
        return;
      }
      throw new Error(`API が ${status} を返しました`);
    } catch (e) {
      // 登録は済んだのに応答だけ届かなかった場合、一覧に鍵の分からないデバイスが残る。立て直す手順を書き、
      // そのデバイスが一覧に出るよう読み直す
      console.error("デバイスの登録に失敗しました", e);
      onCreated();
      setFailure({
        kind: "error",
        title: "デバイスを登録できませんでした",
        message:
          "通信の状態か、サーバーに問題がある可能性があります。少し待ってから、もう一度お試しください。登録だけ済んで鍵を受け取れなかった場合は、一覧に同じ名前のデバイスが増えています。そのデバイスは鍵が分からないので、無効にしてから登録し直してください。",
      });
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  // 上から、登録の欄・登録の結果（鍵の表示か、失敗の理由）の順に並べる（結果が出たら、そこへフォーカスを移す）
  return (
    <>
      <Card title="デバイスを登録する">
        <form noValidate onSubmit={onSubmit} className="flex w-full flex-col gap-4">
          <Field
            id={inputId}
            label="名前"
            required
            hint={`見分けるための名前です（例: StickC 1 号機）。${DEVICE_LABEL_MAX}文字以内`}
            error={error}
            count={<RemainingCount id={inputId} value={label} max={DEVICE_LABEL_MAX} />}
          >
            <input
              ref={input}
              id={inputId}
              type="text"
              autoComplete="off"
              value={label}
              onChange={(e) => {
                setLabel(e.target.value);
                // 直しはじめたら、エラーを消す
                setError(undefined);
              }}
              className={`${inputClass} max-w-md ${borderFor(error)}`}
              {...describedBy(inputId, true, error, true)}
            />
          </Field>
          <div>
            <Button type="submit" aria-disabled={sending}>
              {sending ? "登録中…" : "登録する"}
            </Button>
          </div>
        </form>
      </Card>

      <ActionResult result={failure} />
      {created && <CreatedKey created={created} />}
    </>
  );
}

/**
 * 登録した直後だけ出す、デバイスの ID と鍵。出たらここへフォーカスを移し、読み上げソフトにも伝える。
 * 鍵はサーバーにハッシュしか残らないので、ここで書き写してもらう
 */
function CreatedKey({ created }: { created: Created }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.focus();
  }, [created]);
  return (
    <div ref={box} tabIndex={-1} className={`rounded-2xl ${focusRing}`}>
      <Notice kind="success" title="登録しました">
        <p>
          鍵が表示されるのは今だけです。ファームウェアの設定に書き写してください。このページを離れたり読み込み直したりすると、もう表示できません。
        </p>
        <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)]">
          <dt className="font-bold text-ink-muted">名前</dt>
          <dd className="break-all">{created.device.label}</dd>
          <dt className="font-bold text-ink-muted">デバイスの ID</dt>
          {/* 1 と l、0 と O を見分けて書き写せるよう、等幅の文字で出す */}
          <dd className="font-mono break-all">{created.device.beaconId}</dd>
          <dt className="font-bold text-ink-muted">鍵</dt>
          <dd className="font-mono break-all">{created.apiKey}</dd>
        </dl>
      </Notice>
    </div>
  );
}

/** 持ち主の選択の「（なし）」の値 */
const NO_OWNER = "";

function DeviceRow({
  device,
  members,
  actions,
  assigning,
  assignResult,
  onAssign,
}: {
  device: AdminDevice;
  members: AdminMember[];
  actions: RowActions;
  /** このデバイスの割り当ての応答を待っているか */
  assigning: boolean;
  assignResult: ActionResultValue | null;
  onAssign: (userId: string | null) => void;
}) {
  const selectId = useId();
  const sameOwnerId = useId();
  const ownerId = device.owner?.id ?? NO_OWNER;
  const label = `「${device.label}」`;
  const disabled = device.status === "disabled";
  // 選択肢は無効でないメンバー。いまの持ち主が無効なメンバーなら、選べない形で残す（「（なし）」と見えると、持ち主がいないと誤解するため）
  const activeMembers = members.filter((member) => member.disabledAt === null);
  const disabledOwner =
    device.owner !== null && !activeMembers.some((member) => member.id === device.owner?.id)
      ? device.owner
      : null;
  // 選んだ持ち主。いまの持ち主（base）が変わったら（ほかの運営が変えた、割り当てた）、選んだ値は捨てて、いまの持ち主を出す。
  // 選んだメンバーが読み直しで選択肢から消えた（無効になった）ときも、いまの持ち主に戻す
  // （select の表示は先頭の選択肢に替わるのに、送る値だけが消えたメンバーのまま残るため）
  const [draft, setDraft] = useState<{ base: string; value: string } | null>(null);
  const drafted = draft !== null && draft.base === ownerId ? draft.value : ownerId;
  const selectable =
    drafted === NO_OWNER ||
    drafted === ownerId ||
    activeMembers.some((member) => member.id === drafted);
  const selected = selectable ? drafted : ownerId;
  // いまの持ち主と同じなら、割り当てても何も変わらないので送らない
  const unchanged = selected === ownerId;

  return (
    <li className="flex flex-col gap-3 rounded-2xl bg-sand-50 p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="min-w-0 font-bold break-all">{device.label}</span>
        <Badge tone={disabled ? "neutral" : "success"}>{disabled ? "無効" : "使える"}</Badge>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <dt className="font-bold text-ink-muted">デバイスの ID</dt>
        <dd className="font-mono break-all">{device.beaconId}</dd>
      </dl>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={selectId} className="text-sm font-bold text-ink">
            持ち主
            {/* 行ごとに同じ「持ち主」が並ぶので、読み上げではどのデバイスの欄かも伝える */}
            <span className="sr-only">（{device.label}）</span>
          </label>
          <select
            id={selectId}
            value={selected}
            onChange={(e) => setDraft({ base: ownerId, value: e.target.value })}
            className={`${inputClass} max-w-xs ${borderFor(undefined)}`}
          >
            <option value={NO_OWNER}>（なし）</option>
            {disabledOwner && (
              <option value={disabledOwner.id} disabled>
                {displayName(disabledOwner)}（無効）
              </option>
            )}
            {activeMembers.map((member) => (
              <option key={member.id} value={member.id}>
                {displayName(member)}
              </option>
            ))}
          </select>
        </div>
        {/* 押せない状態でもフォーカスが外れないよう、disabled ではなく aria-disabled にし、押されたら何もしない */}
        <Button
          variant="outline"
          size="sm"
          aria-disabled={actions.locked || unchanged}
          aria-describedby={unchanged && !assigning ? sameOwnerId : undefined}
          onClick={() => {
            if (actions.locked || unchanged) return;
            onAssign(selected === NO_OWNER ? null : selected);
          }}
        >
          {assigning ? "送信中…" : "割り当てる"}
        </Button>
        {unchanged && !assigning && (
          <p id={sameOwnerId} className="text-sm text-ink-muted">
            いまの持ち主と同じです。別の持ち主を選ぶと割り当てられます。
          </p>
        )}
      </div>
      <ActionResult result={assignResult} />
      <div>
        {disabled ? (
          <ActionButton
            variant="outline"
            actions={actions}
            target={{ kind: "enableDevice", id: device.id, label }}
          >
            有効に戻す
          </ActionButton>
        ) : (
          <ActionButton
            variant="text"
            actions={actions}
            target={{ kind: "disableDevice", id: device.id, label }}
          >
            無効にする
          </ActionButton>
        )}
      </div>
      <RowConfirm ids={[device.id]} actions={actions} />
    </li>
  );
}
