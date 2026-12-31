import type {
  SubagentModel,
  SubagentEffort,
  ServiceTier,
  PersonaContext,
} from "@hibana/shared/settings";
import {
  modelEffort,
  normalizeContext,
  PERSONA_PRESETS,
  type MultiAgentRoles,
} from "@hibana/shared/settings";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import type { Preset } from "./api";
import emaIcon from "@hibana/shared/personas/default.png";
import sherryIcon from "@hibana/shared/personas/sherry.png";
import hiroIcon from "@hibana/shared/personas/hiro.png";
import ananIcon from "@hibana/shared/personas/anan.png";
import { Select } from "./controls";
import {
  Row,
  type Mark,
  type Pulse,
  type SaveMarks,
  type SaveState,
} from "./save";
import { useTrackBotSync } from "./sync";
import { Section, SubjectContext } from "./ui";

/* ============================================================
   サーバー設定とマイ設定で共用するもの
   - 保存: 往復を待たずに画面を更新し、失敗したら巻き戻す
   - コンテキストの節（エージェントの節は Agent.tsx）
   ============================================================ */

export type OverlaySettings = {
  selection?: {
    provider?: string;
    model?: string;
    effort?: string | null;
  } | null;
  effort?: string | null;
  service_tier?: ServiceTier | null;
  subagent_enabled?: boolean | null;
  ultra_mode?: boolean | null;
  multi_agent?: boolean | null;
  multi_agent_roles?: MultiAgentRoles | null;
  subagent_model?: SubagentModel | null;
  subagent_effort?: SubagentEffort | null;
  jev_enabled?: boolean | null;
  jev_task_enabled?: boolean | null;
  context?: PersonaContext | null;
};

/** PATCH の本文と、変えた設定行のキー（保存の印を出す行）。 */
export type PatchFn = (body: Record<string, unknown>, row: string) => void;

/** PATCH body → 画面用 settings。サーバーの applyPatch と同じ形にして、往復前に画面が変わるようにする。 */
function applyLocalPatch<T extends OverlaySettings>(
  current: T,
  body: Record<string, unknown>,
  presets: Preset[],
  blankReset = false,
): T {
  const next: Record<string, unknown> = { ...current };

  if (body.preset === "reset") {
    // マイ設定のデフォルトは「未設定」なので、押した瞬間に選択を外す。
    // サーバー設定のリセットは環境の具体値で、応答が来るまで今の表示を残す。
    if (blankReset) {
      next.selection = null;
      next.effort = null;
    }
  } else if (typeof body.preset === "string") {
    const p = presets.find((x) => x.id === body.preset);
    if (p) {
      next.selection = {
        provider: p.provider,
        model: p.model ?? p.label.split("/").pop()?.trim(),
        effort:
          body.effort !== undefined
            ? (body.effort as string | null)
            : modelEffort(p.model ?? p.label),
      };
      next.effort = (next.selection as { effort: string }).effort;
    }
  } else if (body.effort !== undefined && current.selection) {
    next.selection = {
      ...current.selection,
      effort: body.effort as string | null,
    };
  }

  if (body.effort !== undefined) next.effort = body.effort;

  if (body.persona === null) next.context = null;
  else if (body.persona !== undefined)
    next.context = normalizeContext({
      persona: body.persona,
      text: body.context_text ?? current.context?.text,
    });

  // selection/context の組み立てと effort の同期は上で処理済み。
  const mapped = new Set(["preset", "effort", "context_text", "persona"]);
  for (const [k, v] of Object.entries(body)) {
    if (!mapped.has(k)) next[k] = v;
  }
  return next as T;
}

/** 「保存済み」の印を出しておく時間。 */
const SAVED_MARK_MS = 3200;

/**
 * PATCH の往復を待たずに画面を更新する。
 * 保存完了まで選択が動かないと体感が遅れるため。失敗時は最後にサーバーが
 * 受け付けた値へ戻す。結果は行の印（marks）と保存状態（save）で返し、
 * 失敗の理由だけ onError に渡す。
 *
 * 連打はキューに積んで in-flight 中の分をまとめる。guild PATCH は行全体の
 * 読み書きなので、同時に 2 本飛ばすと先に返った古い選択で上書きされる。
 */
export function useOptimisticPatch<T extends OverlaySettings>(opts: {
  settings: T | null;
  setSettings: (next: T) => void;
  presets: Preset[];
  send: (
    body: Record<string, unknown>,
  ) => Promise<{ settings: T; snapshot_version?: number }>;
  onError: (message: string) => void;
  scope?: string;
  /** マイ設定の「デフォルト」は null。サーバー設定のリセットとは表示を分ける。 */
  blankReset?: boolean;
}): { patch: PatchFn; save: SaveState; marks: SaveMarks } {
  const trackBotSync = useTrackBotSync();
  const [save, setSave] = useState<SaveState>("idle");
  const [marks, setMarks] = useState<Record<string, Mark>>({});
  const [pulses, setPulses] = useState<Record<string, Pulse>>({});
  const markTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const pulseSeq = useRef(0);
  const settingsRef = useRef(opts.settings);
  settingsRef.current = opts.settings;
  const confirmedRef = useRef<T | null>(null);
  const pendingRef = useRef<{ body: Record<string, unknown>; row: string }[]>(
    [],
  );
  const sendingRef = useRef(false);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const lastScope = useRef(opts.scope);
  const scopeChanged = lastScope.current !== opts.scope;
  if (scopeChanged) {
    lastScope.current = opts.scope;
    confirmedRef.current = null;
    pendingRef.current = [];
    sendingRef.current = false;
  }
  // サーバー切替の同じ描画では前ギルドの settings が残っているので、種まきしない。
  if (!scopeChanged && confirmedRef.current == null && opts.settings) {
    confirmedRef.current = opts.settings;
  }

  const clearMarkTimers = () => {
    for (const timer of Object.values(markTimers.current)) clearTimeout(timer);
    markTimers.current = {};
  };
  useEffect(() => {
    setSave("idle");
    setMarks({});
    setPulses({});
    clearMarkTimers();
  }, [opts.scope]);
  useEffect(() => clearMarkTimers, []);

  const setMark = useCallback((rows: string[], mark: Mark) => {
    if (rows.length === 0) return;
    setMarks((m) => ({
      ...m,
      ...Object.fromEntries(rows.map((r) => [r, mark])),
    }));
    for (const row of rows) {
      clearTimeout(markTimers.current[row]);
      if (mark !== "saved") continue;
      markTimers.current[row] = setTimeout(() => {
        setMarks((m) => {
          if (m[row] !== "saved") return m;
          const { [row]: _done, ...rest } = m;
          return rest;
        });
      }, SAVED_MARK_MS);
    }
  }, []);
  const pulse = useCallback((rows: string[], failed: boolean) => {
    setPulses((p) => ({
      ...p,
      ...Object.fromEntries(
        rows.map((r) => [r, { n: ++pulseSeq.current, failed }]),
      ),
    }));
  }, []);

  const flush = useCallback(() => {
    if (sendingRef.current) return;
    const batch = pendingRef.current;
    if (batch.length === 0) return;
    pendingRef.current = [];
    sendingRef.current = true;
    const merged = Object.assign({}, ...batch.map((x) => x.body)) as Record<
      string,
      unknown
    >;
    const rows = [...new Set(batch.map((x) => x.row))];
    const scope = lastScope.current;
    setSave("saving");

    void (async () => {
      const { send, setSettings, onError, presets, blankReset } =
        optsRef.current;
      try {
        const r = await send(merged);
        // 保存が成立したら、別サーバーへ移っていても bot への反映追跡を始める（#185）。
        trackBotSync(r.snapshot_version);
        // 応答を待つ間に別のサーバーへ移っていたら、前のサーバーの結果は捨てる。
        if (scope !== lastScope.current) return;
        confirmedRef.current = r.settings;
        if (pendingRef.current.length === 0) {
          setSettings(r.settings);
          settingsRef.current = r.settings;
          setSave("saved");
        } else {
          // 後続クリックを消さない: サーバー行の上にまだ送っていない PATCH を載せる。
          let next = r.settings;
          for (const p of pendingRef.current)
            next = applyLocalPatch(next, p.body, presets, blankReset);
          setSettings(next);
          settingsRef.current = next;
        }
        // 同じ行にまだ送っていない変更があれば、その行は「保存中」のままにする。
        const queued = new Set(pendingRef.current.map((x) => x.row));
        setMark(
          rows.filter((row) => !queued.has(row)),
          "saved",
        );
      } catch (e) {
        if (scope !== lastScope.current) return;
        if (pendingRef.current.length === 0) {
          const rollback = confirmedRef.current;
          if (rollback) {
            setSettings(rollback);
            settingsRef.current = rollback;
          }
          setSave("failed");
        }
        setMark(rows, "failed");
        pulse(rows, true);
        onError(String((e as Error).message ?? e));
      } finally {
        if (scope === lastScope.current) {
          sendingRef.current = false;
          flush();
        }
      }
    })();
  }, [pulse, setMark, trackBotSync]);

  const patch = useCallback<PatchFn>(
    (body, row) => {
      const current = settingsRef.current;
      if (!current) return;
      const next = applyLocalPatch(
        current,
        body,
        optsRef.current.presets,
        optsRef.current.blankReset,
      );
      optsRef.current.setSettings(next);
      settingsRef.current = next;
      pendingRef.current.push({ body, row });
      setSave("saving");
      setMark([row], "saving");
      pulse([row], false);
      flush();
    },
    [flush, pulse, setMark],
  );

  return { patch, save, marks: { marks, pulses } };
}

/* ============================================================
   ペルソナ
   ============================================================ */
/** bot が Discord で使うのと同じ画像。火花とカスタムには無い。 */
const PERSONA_ICONS: Partial<Record<string, string>> = {
  default: emaIcon,
  sherry: sherryIcon,
  hiro: hiroIcon,
  anan: ananIcon,
};

/** マイ設定の「デフォルト」。保存値は null で、サーバーのペルソナに従う。 */
const INHERIT = "inherit";

/**
 * プリセットは選んだ時点で保存する。カスタムの文章はうっかり消えると痛いので、
 * 「カスタム」を選ぶと入力欄が開き、「保存」を押すまで今のペルソナのまま。
 */
export function ContextSection({
  scope,
  value,
  draft,
  onDraft,
  patch,
}: {
  scope: "guild" | "me";
  value: PersonaContext | null;
  /** 書きかけの文章。ページを行き来しても残せるよう、持ち主は呼び出し側。null は未編集。 */
  draft: string | null;
  onDraft: (text: string | null) => void;
  patch: PatchFn;
}) {
  const inherit = scope === "me";
  const px = inherit ? "me" : "g";
  const subject = useContext(SubjectContext);
  const saved = value?.persona ?? (inherit ? INHERIT : "default");
  const savedText = value?.text ?? "";
  // 書きかけがあるうちは、保存前でも「カスタム」を選んだ状態にする。
  const selected = draft !== null ? "custom" : saved;
  const text = draft ?? savedText;
  const dirty = saved !== "custom" || text !== savedText;
  // 保存や巻き戻しで保存値が書きかけと同じになったら、書きかけを手放す。
  useEffect(() => {
    if (draft !== null && saved === "custom" && draft === savedText)
      onDraft(null);
  }, [draft, saved, savedText, onDraft]);

  const pick = (next: string) => {
    if (next === "custom") {
      if (saved !== "custom") onDraft(savedText);
      return;
    }
    onDraft(null);
    patch({ persona: next === INHERIT ? null : next }, `${px}-context`);
  };

  return (
    <Section
      id="context"
      title="ペルソナ"
      desc={
        inherit
          ? `${subject}への応答での人格と口調。デフォルトではサーバーのペルソナに従います。`
          : "このサーバーでの応答の人格と口調。"
      }
    >
      <div className="rows">
        <Row
          k={`${px}-context`}
          name="プリセット"
          htmlFor="ctx-persona"
          hint={
            inherit
              ? "「カスタム」を選ぶと、文章を自分で書けます。"
              : "このサーバーでの bot の名前とアイコンも、選んだ人物に替わります（火花は名前だけ）。「カスタム」では文章を自分で書け、名前とアイコンは変わりません。"
          }
          overridden={inherit && !!value}
        >
          <div className="persona-pick">
            {PERSONA_ICONS[selected] && (
              <img
                src={PERSONA_ICONS[selected]}
                alt=""
                width={40}
                height={40}
              />
            )}
            <Select id="ctx-persona" value={selected} onValueChange={pick}>
              {inherit && (
                <option value={INHERIT}>デフォルト（サーバーに従う）</option>
              )}
              {PERSONA_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id === "default" && !inherit
                    ? `デフォルト（${p.label}）`
                    : p.label}
                </option>
              ))}
              <option value="custom">カスタム</option>
            </Select>
          </div>
        </Row>
        {selected === "custom" && (
          <Row
            k={`${px}-context-text`}
            name="カスタムの文章"
            htmlFor="ctx-text"
            block
            after={
              <div className="sec-foot">
                <span>
                  <span className="mono">{text.length.toLocaleString()}</span>{" "}
                  文字
                  {dirty && (
                    <>
                      {" · "}
                      <strong>未保存の変更あり</strong>
                    </>
                  )}
                </span>
                <span className="cell-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={!dirty || !text.trim()}
                    onClick={() =>
                      patch(
                        { persona: "custom", context_text: text },
                        `${px}-context-text`,
                      )
                    }
                  >
                    保存
                  </button>
                </span>
              </div>
            }
          >
            <textarea
              className="textarea"
              id="ctx-text"
              value={text}
              onChange={(e) => onDraft(e.target.value)}
              placeholder="例: あなたは〇〇です。一人称は「私」、口調は…"
            />
          </Row>
        )}
      </div>
    </Section>
  );
}

/** マイ設定の要約に出す、ペルソナの状態。 */
export function personalContextLabel(
  ctx: PersonaContext | null | undefined,
): string {
  if (!ctx) return "デフォルト";
  return PERSONA_PRESETS.find((p) => p.id === ctx.persona)?.label ?? "カスタム";
}
