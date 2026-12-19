import {
  type AnnouncementDetail,
  type AnnouncementInput,
  NOTIFICATION_BODY_MAX,
  NOTIFICATION_TITLE_MAX,
  adminAnnouncementSchema,
  announcementDetailSchema,
  announcementInputSchema,
} from "@app/shared";
import { type FormEvent, type MouseEvent, useCallback, useId, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { client, responseError } from "../api";
import { Button, ButtonLink } from "../components/Button";
import { ConfirmAction } from "../components/ConfirmAction";
import {
  FAILED_MESSAGE,
  Field,
  INVALID_INPUT_MESSAGE,
  describedBy,
  scrollBehavior,
  toFieldErrors,
} from "../components/FormField";
import { borderFor, inputClass } from "../components/formStyles";
import { LoadError, Loading } from "../components/LoadState";
import { PageTitle } from "../components/PageTitle";
import { RemainingCount } from "../components/RemainingCount";
import { type Submit, SubmitResult } from "../components/SubmitResult";
import { TextLink } from "../components/TextLink";
import { isId } from "../ids";
import { useLoad } from "../useLoad";

// 運営がお知らせを作る・直すページ（/admin/notifications/new、/admin/notifications/:id/edit、#61）。
// 入力の決まりは API と同じ announcementInputSchema で先に確かめ、API が返したエラーも同じ形で項目の下に出す。
// 入力欄の見た目とエラーの出し方は、タスクの作成（AdminTaskNewPage）と同じ部品を使う。

type FieldName = keyof AnnouncementInput;
const fieldNames = new Set<string>(Object.keys(announcementInputSchema.shape));
/** 画面での項目の並び順。エラーの要約もこの順に並べる */
const fieldOrder: FieldName[] = ["title", "body"];

type FormValues = Record<FieldName, string>;
type FieldErrors = Partial<Record<FieldName, string>>;

const emptyValues: FormValues = { title: "", body: "" };

/** 作るか、直すか。直すときは、対象の ID と、読み込んだ（保存した）内容を持つ */
type Mode = { kind: "new" } | { kind: "edit"; id: string; saved: FormValues };

/** 送信の状態。成功したら、お知らせのタイトルと ID を持つ */
type FormSubmit = Submit<FieldName, { title: string; id: string }>;

const detailPath = (id: string) => `/notifications/${encodeURIComponent(id)}`;

export function AdminNotificationFormPage() {
  const { id } = useParams();
  if (id === undefined) return <NotificationForm mode={{ kind: "new" }} />;
  // ID の形でなければ、そのお知らせはない。API のパスを差し替えられないよう、呼ばずに「見つかりません」を出す
  if (!isId(id)) return <NotFound />;
  // 別のお知らせの編集へ移ったら、読み込みも入力も最初からやり直す
  return <EditNotification key={id} id={id} />;
}

function NotFound() {
  return (
    <>
      <PageTitle title="お知らせが見つかりません">
        削除されたか、URL が間違っている可能性があります。
      </PageTitle>
      <div>
        <ButtonLink to="/admin" variant="outline">
          運営画面のホームへ戻る
        </ButtonLink>
      </div>
    </>
  );
}

type Loaded = { found: true; data: AnnouncementDetail } | { found: false };

/** 直す前に、いまの内容を読み込む。運営向けの読み込みの API はないので、メンバー向けの詳細を使う（読み込んでも既読にはしない） */
function EditNotification({ id }: { id: string }) {
  const loadDetail = useCallback(async (): Promise<Loaded> => {
    const res = await client.api.notifications[":id"].$get({ param: { id } });
    if (res.ok) return { found: true, data: announcementDetailSchema.parse(await res.json()) };
    const status: number = res.status;
    if (status === 404) return { found: false };
    throw responseError(status);
  }, [id]);
  const { state, retry } = useLoad(loadDetail);

  if (state.status === "loading") {
    return (
      <>
        <PageTitle title="お知らせを編集" />
        <Loading />
      </>
    );
  }
  if (state.status === "error") {
    return (
      <>
        <PageTitle title="お知らせを編集" />
        <LoadError title="お知らせを読み込めませんでした" reason={state.reason} onRetry={retry} />
      </>
    );
  }
  if (!state.data.found) return <NotFound />;
  const { data } = state.data;
  // 送り先は URL の値ではなく、読み込んだお知らせの ID
  return (
    <NotificationForm
      mode={{ kind: "edit", id: data.id, saved: { title: data.title, body: data.body } }}
    />
  );
}

/**
 * 送信に成功したあとのフォーム。送った時点から変わっていない欄だけを next の値に替え、
 * 応答を待つあいだに書き換えられた欄は残す
 */
function settle(current: FormValues, sent: FormValues, next: FormValues): FormValues {
  return {
    title: current.title === sent.title ? next.title : current.title,
    body: current.body === sent.body ? next.body : current.body,
  };
}

function NotificationForm({ mode }: { mode: Mode }) {
  const id = useId();
  const navigate = useNavigate();
  const location = useLocation();
  const editing = mode.kind === "edit";
  /** 「戻る」で消えてしまうかを決める基準。作るときは空、直すときは保存した内容 */
  const [baseline, setBaseline] = useState<FormValues>(
    mode.kind === "edit" ? mode.saved : emptyValues,
  );
  const [values, setValues] = useState<FormValues>(baseline);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submit, setSubmit] = useState<FormSubmit>({ status: "idle" });
  /** 送信中か。state は次の描画まで変わらないので、同じ描画のうちに 2 回押されても止められるよう ref で持つ */
  const submittingRef = useRef(false);
  /** 入力の途中で「戻る」を押し、確認を出しているところ。押した「戻る」（やめたらフォーカスを戻す先）を持つ */
  const [confirmingBack, setConfirmingBack] = useState<{ opener: HTMLElement } | null>(null);

  const f = (name: FieldName) => `${id}-${name}`;
  const texts = editing
    ? { ok: "お知らせを更新しました", failed: "お知らせを更新できませんでした" }
    : { ok: "お知らせを作成しました", failed: "お知らせを作成できませんでした" };

  function update(name: FieldName, value: string) {
    setValues((prev) => ({ ...prev, [name]: value }));
    // 直しはじめた項目のエラーは消す
    setErrors((prev) => ({ ...prev, [name]: undefined }));
  }

  function leave() {
    // URL を直接開いたときは戻る先がないので、作るときは運営画面のホーム、直すときはそのお知らせへ移る
    if (location.key === "default") navigate(mode.kind === "edit" ? detailPath(mode.id) : "/admin");
    else navigate(-1);
  }

  function goBack(e: MouseEvent<HTMLButtonElement>) {
    // 保存していない入力があれば、消えてしまう前に確かめる
    const dirty = values.title !== baseline.title || values.body !== baseline.body;
    if (dirty) setConfirmingBack({ opener: e.currentTarget });
    else leave();
  }

  /** エラーの要約のリンクから、その項目の入力欄へフォーカスを移す */
  function jumpTo(name: FieldName) {
    const target = document.getElementById(f(name));
    target?.focus();
    target?.scrollIntoView?.({ block: "center", behavior: scrollBehavior() });
  }

  /** 失敗の表示を出す。項目ごとのエラーは、画面の並び順で要約にも並べる */
  function showErrors(fieldErrors: FieldErrors, message: string) {
    setErrors(fieldErrors);
    const items = fieldOrder.flatMap((name) => {
      const error = fieldErrors[name];
      return error ? [{ name, message: error }] : [];
    });
    setSubmit({ status: "error", message, items });
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // 送信中にもう一度押されても、重ねて送らない
    if (submittingRef.current) return;

    const parsed = announcementInputSchema.safeParse(values);
    if (!parsed.success) {
      const { errors: fieldErrors, hasOther } = toFieldErrors<FieldName>(
        parsed.error.issues,
        fieldNames,
      );
      showErrors(fieldErrors, hasOther ? FAILED_MESSAGE : INVALID_INPUT_MESSAGE);
      return;
    }

    // 送った時点の入力。応答を待つあいだに書き換えられたかどうかを見るために控える
    const sent = values;
    submittingRef.current = true;
    setErrors({});
    setSubmit({ status: "loading" });
    try {
      const res =
        mode.kind === "edit"
          ? await client.api.admin.notifications[":id"].$patch({
              param: { id: mode.id },
              json: parsed.data,
            })
          : await client.api.admin.notifications.$post({ json: parsed.data });
      // 権限チェック（requireAdmin）が返す 401・403 などは、ルートの型に出てこないので、number に広げて見る
      const status: number = res.status;
      if (status === 200 || status === 201) {
        const saved = adminAnnouncementSchema.parse(await res.json());
        if (mode.kind === "edit") {
          // 保存された内容（前後の空白などを整えたもの）を、次の「戻る」の基準にする
          const next = { title: saved.title, body: saved.body };
          setBaseline(next);
          setValues((current) => settle(current, sent, next));
        } else {
          // 送った内容が残ったままだと、もう一度「投稿」を押したときに同じお知らせができるので、空に戻す
          setValues((current) => settle(current, sent, emptyValues));
        }
        setSubmit({ status: "ok", title: saved.title, id: saved.id });
        return;
      }
      if (status === 400) {
        const body: unknown = await res.json();
        const issues =
          typeof body === "object" &&
          body !== null &&
          "issues" in body &&
          Array.isArray(body.issues)
            ? (body.issues as { path: unknown[]; message: string }[])
            : null;
        if (issues === null) throw new Error("API が 400 を返しました（issues なし）");
        const { errors: fieldErrors, hasOther } = toFieldErrors<FieldName>(issues, fieldNames);
        if (hasOther) console.error("入力欄に結び付かないエラーが返りました", issues);
        showErrors(fieldErrors, hasOther ? FAILED_MESSAGE : INVALID_INPUT_MESSAGE);
        return;
      }
      if (status === 401) {
        setSubmit({ status: "unauthorized" });
        return;
      }
      if (status === 403) {
        setSubmit({ status: "error", message: "この操作は運営のみ利用できます" });
        return;
      }
      if (status === 404) {
        setSubmit({
          status: "error",
          message: "このお知らせは見つかりませんでした。削除された可能性があります",
        });
        return;
      }
      throw new Error(`API が ${status} を返しました`);
    } catch (e) {
      // 利用者には決まった文だけを見せ、詳しい原因は開発者ツールに残す
      console.error(editing ? "お知らせの更新に失敗しました" : "お知らせの作成に失敗しました", e);
      setSubmit({ status: "error", message: FAILED_MESSAGE });
    } finally {
      submittingRef.current = false;
    }
  }

  const loading = submit.status === "loading";
  return (
    <>
      <div>
        <Button variant="text" size="sm" onClick={goBack} className="-ml-3">
          <span aria-hidden="true">←</span>
          戻る
        </Button>
      </div>
      {/* alert / confirm は使わず、ページの中に出す。やめたら（Esc でも）押した「戻る」へフォーカスを戻す */}
      {confirmingBack && (
        <ConfirmAction
          question="入力した内容は保存されていません。戻ると消えますが、よろしいですか？"
          confirmLabel="内容を消して戻る"
          cancelLabel="入力を続ける"
          opener={confirmingBack.opener}
          onConfirm={leave}
          onCancel={() => setConfirmingBack(null)}
        />
      )}

      {editing ? (
        <PageTitle title="お知らせを編集">
          保存すると、全員の一覧の内容が置き換わります。読んだ人の未読には戻りません。
        </PageTitle>
      ) : (
        <PageTitle title="お知らせを作成">
          全員に届くお知らせを書きます。投稿した時点で、全員のお知らせの一覧に出ます。
        </PageTitle>
      )}

      <SubmitResult
        submit={submit}
        errors={errors}
        onJump={jumpTo}
        successTitle={texts.ok}
        errorTitle={texts.failed}
        successBody={(ok) => (
          <>
            <p>
              「{ok.title}」を{editing ? "更新" : "作成"}しました。
              <TextLink to={detailPath(ok.id)}>
                {editing ? "お知らせを見る" : "作成したお知らせを見る"}
              </TextLink>
            </p>
            {!editing && <p>続けて別のお知らせを作ることもできます。</p>}
          </>
        )}
      />

      <form
        noValidate
        onSubmit={onSubmit}
        className="flex w-full flex-col gap-6 rounded-3xl bg-white p-5 shadow-soft sm:p-7"
      >
        <Field
          id={f("title")}
          label="タイトル"
          required
          hint={`${NOTIFICATION_TITLE_MAX}文字以内`}
          error={errors.title}
          count={
            <RemainingCount id={f("title")} value={values.title} max={NOTIFICATION_TITLE_MAX} />
          }
        >
          <input
            id={f("title")}
            type="text"
            value={values.title}
            onChange={(e) => update("title", e.target.value)}
            className={`${inputClass} ${borderFor(errors.title)}`}
            {...describedBy(f("title"), true, errors.title, true)}
          />
        </Field>

        <Field
          id={f("body")}
          label="本文"
          required
          hint={`${NOTIFICATION_BODY_MAX}文字以内。改行はそのまま表示され、https:// で始まる URL はリンクになります`}
          error={errors.body}
          count={<RemainingCount id={f("body")} value={values.body} max={NOTIFICATION_BODY_MAX} />}
        >
          <textarea
            id={f("body")}
            rows={8}
            value={values.body}
            onChange={(e) => update("body", e.target.value)}
            className={`${inputClass} ${borderFor(errors.body)}`}
            {...describedBy(f("body"), true, errors.body, true)}
          />
        </Field>

        <div className="flex justify-end">
          <Button type="submit" aria-disabled={loading}>
            {editing ? (loading ? "保存中…" : "保存") : loading ? "投稿中…" : "投稿"}
          </Button>
        </div>
      </form>
    </>
  );
}
