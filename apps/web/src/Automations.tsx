import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  AUTOMATION_ACTIONS_MAX,
  AUTOMATION_MATCH_MAX,
  AUTOMATION_NAME_MAX,
  AUTOMATION_REACTION_ROLES_MAX,
  AUTOMATION_TEXT_MAX,
  AUTOMATIONS_MAX,
  automationRoleIds,
  emojiKey,
  hasMessage,
  isAutomationEmoji,
  parseMessageLink,
  type Automation,
  type AutomationAction,
  type AutomationMatch,
  type AutomationOptions,
  type AutomationTrigger,
  type AutomationTriggerType,
} from "@hibana/shared/automations";
import { api } from "./api";
import { ChannelSelect, type Channel } from "./channels";
import { Select } from "./controls";
import { useTrackBotSync } from "./sync";
import { Alert, BoolSeg, Icon, Loading, Section, type Toast } from "./ui";

/* ============================================================
   自動アクション（#234・#236）
   サーバーでの出来事をきっかけに、ロール・投稿・リアクションをする。
   一覧ごと保存する（自動保存しない）。docs/automations.md
   ============================================================ */

type Loaded = { automations: Automation[]; can_edit: boolean };

type ReactionRoles = Extract<AutomationTrigger, { type: "reaction_role" }>;

const TRIGGERS: Record<AutomationTriggerType, string> = {
  reaction_role: "リアクションでロールを選ぶ",
  reaction_add: "リアクションを付けた",
  reaction_remove: "リアクションを外した",
  member_join: "メンバーが参加した",
  message: "メッセージに語句がある",
  voice_join: "通話に入った",
  voice_leave: "通話から出た",
};
const ACTIONS: Record<
  AutomationAction["type"],
  { label: string; icon: ReactNode }
> = {
  add_role: { label: "ロールを付ける", icon: <Icon.user size={14} /> },
  remove_role: { label: "ロールを外す", icon: <Icon.user size={14} /> },
  post: { label: "投稿", icon: <Icon.doc size={14} /> },
  react: { label: "リアクション", icon: <Icon.smile size={14} /> },
};
const MATCHES: Record<AutomationMatch, string> = {
  contains: "含む",
  equals: "完全に一致する",
  starts_with: "で始まる",
};
const ROLE_PROBLEMS = {
  everyone: "使えません",
  managed: "連携サービスが管理しているため使えません",
  management: "管理系の権限を持つため使えません",
} as const;

const newId = () =>
  globalThis.crypto?.randomUUID?.() ??
  `a-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const isId = (value: string) => /^\d{17,20}$/.test(value);

/** きっかけの種類を変えたときの値。同じ意味の欄は引き継ぐ。 */
function newTrigger(
  type: AutomationTriggerType,
  from?: AutomationTrigger,
): AutomationTrigger {
  switch (type) {
    case "reaction_role": {
      const reaction =
        from?.type === "reaction_add" || from?.type === "reaction_remove"
          ? from
          : undefined;
      return {
        type,
        channel_id: reaction?.channel_id ?? "",
        // 空のまま持ち、入るまで保存を止める。
        message_id: reaction?.message_id ?? "",
        roles: [{ emoji: reaction?.emoji ?? "", role_id: "" }],
        remove: true,
      };
    }
    case "reaction_add":
    case "reaction_remove":
      if (from?.type === "reaction_add" || from?.type === "reaction_remove")
        return { ...from, type };
      return from?.type === "reaction_role"
        ? {
            type,
            channel_id: from.channel_id,
            message_id: from.message_id || null,
            emoji: from.roles[0]?.emoji || null,
          }
        : { type, channel_id: "", message_id: null, emoji: null };
    case "member_join":
      return { type };
    case "message":
      return { type, channel_id: null, match: "contains", text: "" };
    case "voice_join":
    case "voice_leave":
      return from?.type === "voice_join" || from?.type === "voice_leave"
        ? { ...from, type }
        : { type, channel_id: null };
  }
}

function newAction(type: AutomationAction["type"]): AutomationAction {
  switch (type) {
    case "add_role":
    case "remove_role":
      return { type, role_id: "" };
    case "post":
      return { type, channel_id: null, text: "" };
    case "react":
      return { type, emoji: "" };
  }
}

/** きっかけの種類を変える。「リアクションでロールを選ぶ」は組がすることを
 *  兼ねるので、ロール 1 つは「すること」との間で引き継ぐ。 */
function withTrigger(a: Automation, type: AutomationTriggerType): Automation {
  if (type === a.trigger.type) return a;
  const trigger = newTrigger(type, a.trigger);
  if (trigger.type === "reaction_role") {
    const given = a.actions.find((x) => x.type === "add_role");
    if (given?.type === "add_role") trigger.roles[0]!.role_id = given.role_id;
    return { ...a, trigger, actions: [] };
  }
  if (a.trigger.type === "reaction_role")
    return {
      ...a,
      trigger,
      actions: [
        { type: "add_role", role_id: a.trigger.roles[0]?.role_id ?? "" },
      ],
    };
  return { ...a, trigger };
}

/** 保存前に、画面で分かる誤りを先に出す。最終的な検証は API が行う。 */
function problems(list: Automation[]): string[] {
  const out: string[] = [];
  list.forEach((a, i) => {
    const label = a.name.trim() || `${i + 1} 件目`;
    const add = (text: string) => out.push(`${label}: ${text}`);
    const t = a.trigger;
    if (t.type === "reaction_add" || t.type === "reaction_remove") {
      if (t.message_id !== null && !isId(t.message_id))
        add("このサーバーのメッセージのリンクを貼ってください");
      else if (!t.channel_id)
        add("メッセージのリンクか、チャンネルを入れてください");
      if (t.emoji !== null && !isAutomationEmoji(t.emoji))
        add(`「${t.emoji}」は絵文字ではありません`);
    }
    if (t.type === "reaction_role") {
      if (!isId(t.message_id))
        add("このサーバーのメッセージのリンクを貼ってください");
      const wrong = t.roles.find((r) => !isAutomationEmoji(r.emoji));
      if (wrong)
        add(
          wrong.emoji
            ? `「${wrong.emoji}」は絵文字ではありません`
            : "絵文字を入れてください",
        );
      if (t.roles.some((r) => !r.role_id)) add("ロールを選んでください");
      const twice = (keys: string[]) => new Set(keys).size < keys.length;
      if (twice(t.roles.flatMap((r) => (r.emoji ? [emojiKey(r.emoji)] : []))))
        add("同じ絵文字が 2 回あります");
      if (twice(t.roles.flatMap((r) => (r.role_id ? [r.role_id] : []))))
        add("同じロールが 2 回あります");
    }
    if (t.type === "message" && !t.text.trim())
      add("きっかけの語句を入れてください");
    if (!a.actions.length && t.type !== "reaction_role")
      add("することがありません");
    for (const x of a.actions) {
      if ((x.type === "add_role" || x.type === "remove_role") && !x.role_id)
        add("ロールを選んでください");
      if (x.type === "post") {
        if (!x.text.trim()) add("投稿の本文を入れてください");
        if (x.channel_id === null && !hasMessage(t.type))
          add("投稿先のチャンネルを選んでください");
      }
      if (x.type === "react") {
        if (!hasMessage(t.type))
          add("このきっかけにはメッセージが無いので、リアクションはできません");
        else if (!isAutomationEmoji(x.emoji))
          add("リアクションの絵文字を 1 つ入れてください");
      }
    }
  });
  return out;
}

export function GuildAutomations({
  guildId,
  push,
}: {
  guildId: string;
  push: (kind: Toast["kind"], text: string) => void;
}) {
  const listId = useId();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [draft, setDraft] = useState<Automation[]>([]);
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [options, setOptions] = useState<AutomationOptions | null>(null);
  const [optionsError, setOptionsError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const trackBotSync = useTrackBotSync();

  const load = useCallback(async () => {
    setError("");
    try {
      const r = await api<Loaded>(`/api/guilds/${guildId}/automations`);
      setLoaded(r);
      setDraft(r.automations);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [guildId]);

  useEffect(() => {
    void load();
    const failed = (e: unknown) => setOptionsError((e as Error).message);
    api<{ channels: Channel[] }>(`/api/guilds/${guildId}/channels`)
      .then((r) => setChannels(r.channels))
      .catch((e) => {
        setChannels([]);
        failed(e);
      });
    api<AutomationOptions>(`/api/guilds/${guildId}/automation-options`)
      .then(setOptions)
      .catch((e) => {
        setOptions({
          roles: [],
          voice_channels: [],
          emojis: [],
          bot_manages_roles: null,
        });
        failed(e);
      });
  }, [guildId, load]);

  const dirty = useMemo(
    () =>
      loaded !== null &&
      JSON.stringify(draft) !== JSON.stringify(loaded.automations),
    [draft, loaded],
  );
  const issues = useMemo(() => problems(draft), [draft]);
  const editable = loaded?.can_edit ?? false;
  const usesRoles = draft.some((a) => automationRoleIds(a).length > 0);

  async function save() {
    setBusy(true);
    try {
      const r = await api<{
        automations: Automation[];
        snapshot_version?: number;
      }>(`/api/guilds/${guildId}/automations`, {
        method: "PUT",
        body: JSON.stringify({ automations: draft }),
      });
      setLoaded((l) => (l ? { ...l, automations: r.automations } : l));
      setDraft(r.automations);
      trackBotSync(r.snapshot_version);
      push("ok", "保存しました");
    } catch (e) {
      push("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      id="automations"
      title="自動アクション"
      desc="リアクション・参加・メッセージの語句・通話の出入りをきっかけに、その人のロールを変えたり、投稿やリアクションをしたりします。bot がしたことでは動きません。bot が止まっている間の出来事は、後から処理しません。"
    >
      {error && <Alert>{error}</Alert>}
      {loaded && !editable && (
        <Alert>
          編集できるのは、Discord
          でこのサーバーの「サーバー管理」権限を持つ人だけです。
        </Alert>
      )}
      {!loaded && !error && <Loading />}
      {loaded && (
        <>
          <div className="toolbar">
            <button
              type="button"
              className="btn"
              disabled={!editable || draft.length >= AUTOMATIONS_MAX}
              onClick={() =>
                setDraft((list) => [
                  ...list,
                  {
                    id: newId(),
                    name: "",
                    enabled: true,
                    trigger: newTrigger("reaction_role"),
                    actions: [],
                  },
                ])
              }
            >
              <Icon.plus size={14} />
              追加
            </button>
            <span className="grow" />
            {dirty && (
              <span className="muted sched-dirty" role="status">
                未保存の変更があります
              </span>
            )}
            <button
              type="button"
              className="btn"
              disabled={!dirty || busy}
              onClick={() => setDraft(loaded.automations)}
            >
              元に戻す
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!editable || !dirty || busy || issues.length > 0}
              onClick={() => void save()}
            >
              保存
            </button>
          </div>
          {dirty && issues.length > 0 && (
            <Alert>
              {issues.slice(0, 3).join(" / ")}
              {issues.length > 3 && ` ほか ${issues.length - 3} 件`}
            </Alert>
          )}
          {optionsError && (
            <Alert>
              チャンネルやロールの一覧を取れませんでした: {optionsError}
            </Alert>
          )}
          {usesRoles && options?.bot_manages_roles === false && (
            <Alert>
              bot に「ロールの管理」権限がないので、ロールを変えられません。
              Discord のサーバー設定で bot のロールに付けてください。
            </Alert>
          )}
          {!draft.length ? (
            <p className="muted">自動アクションはありません。</p>
          ) : (
            <ul className="sched-list">
              {draft.map((a, i) => (
                <AutomationCard
                  key={a.id}
                  automation={a}
                  index={i}
                  guildId={guildId}
                  channels={channels}
                  options={options}
                  emojiList={`${listId}-emojis`}
                  disabled={!editable || busy}
                  onChange={(next) =>
                    setDraft((list) => list.map((x, j) => (j === i ? next : x)))
                  }
                  onRemove={() =>
                    setDraft((list) => list.filter((_, j) => j !== i))
                  }
                />
              ))}
            </ul>
          )}
          <datalist id={`${listId}-emojis`}>
            {(options?.emojis ?? []).map((e) => (
              <option
                key={e.id}
                value={`<${e.animated ? "a" : ""}:${e.name}:${e.id}>`}
              >
                {e.name}
              </option>
            ))}
          </datalist>
          <p className="field-hint sched-assets">
            1 つのサーバーで {AUTOMATIONS_MAX}{" "}
            件までです。投稿とリアクションは、1 件につき 1 分 10
            回までで、超えた分は送りません。管理者・サーバー管理・ロールの管理・BAN
            などの管理系の権限を持つロールは扱えません。
          </p>
        </>
      )}
    </Section>
  );
}

function AutomationCard({
  automation: a,
  index,
  guildId,
  channels,
  options,
  emojiList,
  disabled,
  onChange,
  onRemove,
}: {
  automation: Automation;
  index: number;
  guildId: string;
  channels: Channel[] | null;
  options: AutomationOptions | null;
  emojiList: string;
  disabled: boolean;
  onChange: (next: Automation) => void;
  onRemove: () => void;
}) {
  const id = useId();
  const title = a.name.trim() || `自動アクション ${index + 1}`;
  const onMessage = hasMessage(a.trigger.type);
  const setAction = (i: number, next: AutomationAction) =>
    onChange({
      ...a,
      actions: a.actions.map((x, j) => (j === i ? next : x)),
    });
  return (
    <li className="sched" aria-label={title}>
      <div className="sched-head">
        <div className="field sched-name">
          <label htmlFor={`${id}-name`}>名前</label>
          <input
            id={`${id}-name`}
            className="input"
            value={a.name}
            maxLength={AUTOMATION_NAME_MAX}
            placeholder={`自動アクション ${index + 1}`}
            disabled={disabled}
            onChange={(e) => onChange({ ...a, name: e.target.value })}
          />
        </div>
        <div className="field">
          <span className="field-name" id={`${id}-enabled`}>
            有効
          </span>
          <BoolSeg
            labelledBy={`${id}-enabled`}
            value={a.enabled}
            onChange={(enabled) => !disabled && onChange({ ...a, enabled })}
          />
        </div>
        <button
          type="button"
          className="icon-btn sched-remove"
          title="削除"
          aria-label={`${title} を削除`}
          disabled={disabled}
          onClick={onRemove}
        >
          <Icon.trash />
        </button>
      </div>
      <div className="sched-post">
        <div className="field">
          <label htmlFor={`${id}-trigger`}>きっかけ</label>
          <Select
            id={`${id}-trigger`}
            value={a.trigger.type}
            disabled={disabled}
            onValueChange={(type) =>
              onChange(withTrigger(a, type as AutomationTriggerType))
            }
          >
            {Object.entries(TRIGGERS).map(([type, label]) => (
              <option key={type} value={type}>
                {label}
              </option>
            ))}
          </Select>
        </div>
        <TriggerFields
          id={id}
          trigger={a.trigger}
          guildId={guildId}
          channels={channels}
          voiceChannels={options?.voice_channels ?? null}
          roles={options?.roles ?? null}
          emojiList={emojiList}
          disabled={disabled}
          onChange={(trigger) => onChange({ ...a, trigger })}
        />
      </div>
      {a.trigger.type !== "reaction_role" && (
        <>
          <ol className="sched-actions">
            {a.actions.map((x, i) => (
              <li key={i} className="sched-action">
                <div className="sched-action-head">
                  <span className="sched-action-kind">
                    {ACTIONS[x.type].icon} {ACTIONS[x.type].label}
                  </span>
                  <button
                    type="button"
                    className="icon-btn"
                    title="このアクションを外す"
                    aria-label={`${i + 1} 番目のアクションを外す`}
                    disabled={disabled || a.actions.length <= 1}
                    onClick={() =>
                      onChange({
                        ...a,
                        actions: a.actions.filter((_, j) => j !== i),
                      })
                    }
                  >
                    <Icon.close />
                  </button>
                </div>
                <ActionFields
                  id={`${id}-a${i}`}
                  action={x}
                  onMessage={onMessage}
                  channels={channels}
                  roles={options?.roles ?? null}
                  emojiList={emojiList}
                  disabled={disabled}
                  onChange={(next) => setAction(i, next)}
                />
              </li>
            ))}
          </ol>
          <div className="sched-add">
            {(Object.keys(ACTIONS) as AutomationAction["type"][]).map(
              (type) => (
                <button
                  key={type}
                  type="button"
                  className="btn btn-sm"
                  disabled={
                    disabled ||
                    a.actions.length >= AUTOMATION_ACTIONS_MAX ||
                    (type === "react" && !onMessage)
                  }
                  onClick={() =>
                    onChange({ ...a, actions: [...a.actions, newAction(type)] })
                  }
                >
                  <Icon.plus size={14} />
                  {ACTIONS[type].label}
                </button>
              ),
            )}
          </div>
        </>
      )}
    </li>
  );
}

function TriggerFields({
  id,
  trigger: t,
  guildId,
  channels,
  voiceChannels,
  roles,
  emojiList,
  disabled,
  onChange,
}: {
  id: string;
  trigger: AutomationTrigger;
  guildId: string;
  channels: Channel[] | null;
  voiceChannels: Channel[] | null;
  roles: AutomationOptions["roles"] | null;
  emojiList: string;
  disabled: boolean;
  onChange: (next: AutomationTrigger) => void;
}) {
  switch (t.type) {
    case "member_join":
      return null;
    case "reaction_role":
      return (
        <ReactionRoleFields
          id={id}
          trigger={t}
          guildId={guildId}
          roles={roles}
          emojiList={emojiList}
          disabled={disabled}
          onChange={onChange}
        />
      );
    case "reaction_add":
    case "reaction_remove":
      return (
        <>
          <EmojiField
            id={`${id}-emoji`}
            label="絵文字"
            value={t.emoji ?? ""}
            placeholder="空ならどれでも"
            list={emojiList}
            disabled={disabled}
            onChange={(emoji) => onChange({ ...t, emoji: emoji || null })}
          />
          <MessageLinkField
            id={`${id}-message`}
            guildId={guildId}
            channelId={t.channel_id}
            messageId={t.message_id ?? ""}
            placeholder="空なら、チャンネルのどのメッセージでも"
            disabled={disabled}
            onChange={({ message_id, ...at }) =>
              onChange({ ...t, ...at, message_id: message_id || null })
            }
          />
          {t.message_id === null && (
            <div className="field">
              <label htmlFor={`${id}-channel`}>チャンネル</label>
              <ChannelSelect
                id={`${id}-channel`}
                value={t.channel_id}
                channels={channels}
                disabled={disabled}
                onChange={(channel_id) => onChange({ ...t, channel_id })}
              />
            </div>
          )}
        </>
      );
    case "message":
      return (
        <>
          <div className="field">
            <label htmlFor={`${id}-channel`}>チャンネル</label>
            <ChannelSelect
              id={`${id}-channel`}
              value={t.channel_id ?? ""}
              channels={channels}
              none="どこでも"
              disabled={disabled}
              onChange={(channel) =>
                onChange({ ...t, channel_id: channel || null })
              }
            />
          </div>
          <div className="field">
            <label htmlFor={`${id}-text`}>語句</label>
            <input
              id={`${id}-text`}
              className="input"
              value={t.text}
              maxLength={AUTOMATION_MATCH_MAX}
              placeholder="大文字と小文字、全角と半角は区別しません"
              disabled={disabled}
              onChange={(e) => onChange({ ...t, text: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor={`${id}-match`}>照合</label>
            <Select
              id={`${id}-match`}
              value={t.match}
              disabled={disabled}
              onValueChange={(match) =>
                onChange({ ...t, match: match as AutomationMatch })
              }
            >
              {Object.entries(MATCHES).map(([match, label]) => (
                <option key={match} value={match}>
                  {label}
                </option>
              ))}
            </Select>
          </div>
        </>
      );
    case "voice_join":
    case "voice_leave":
      return (
        <div className="field">
          <label htmlFor={`${id}-channel`}>ボイスチャンネル</label>
          <ChannelSelect
            id={`${id}-channel`}
            value={t.channel_id ?? ""}
            channels={voiceChannels}
            none="どこでも（移動は数えない）"
            prefix=""
            disabled={disabled}
            onChange={(channel) =>
              onChange({ ...t, channel_id: channel || null })
            }
          />
        </div>
      );
  }
}

function ActionFields({
  id,
  action: x,
  onMessage,
  channels,
  roles,
  emojiList,
  disabled,
  onChange,
}: {
  id: string;
  action: AutomationAction;
  onMessage: boolean;
  channels: Channel[] | null;
  roles: AutomationOptions["roles"] | null;
  emojiList: string;
  disabled: boolean;
  onChange: (next: AutomationAction) => void;
}) {
  if (x.type === "react")
    return (
      <EmojiField
        id={`${id}-emoji`}
        label="付ける絵文字"
        value={x.emoji}
        placeholder="👍"
        list={emojiList}
        disabled={disabled}
        onChange={(emoji) => onChange({ ...x, emoji })}
      />
    );
  if (x.type === "post")
    return (
      <div className="sched-post">
        <div className="field">
          <label htmlFor={`${id}-channel`}>投稿先</label>
          <ChannelSelect
            id={`${id}-channel`}
            value={x.channel_id ?? ""}
            channels={channels}
            none={onMessage ? "きっかけのチャンネル" : "選んでください"}
            disabled={disabled}
            onChange={(channel) =>
              onChange({ ...x, channel_id: channel || null })
            }
          />
        </div>
        <div className="field sched-text">
          <label htmlFor={`${id}-text`}>本文</label>
          <textarea
            id={`${id}-text`}
            className="textarea"
            rows={2}
            maxLength={AUTOMATION_TEXT_MAX}
            value={x.text}
            disabled={disabled}
            placeholder="{user} さん、ようこそ！"
            onChange={(e) => onChange({ ...x, text: e.target.value })}
          />
          <p className="field-hint">
            <span className="mono">{"{user}"}</span> 本人へのメンション、
            <span className="mono">{"{user_name}"}</span> 表示名、
            <span className="mono">{"{server}"}</span> サーバー名、
            <span className="mono">{"{channel}"}</span>{" "}
            きっかけのチャンネル。通知が飛ぶのは本人だけです。
          </p>
        </div>
      </div>
    );
  return (
    <RoleField
      id={`${id}-role`}
      value={x.role_id}
      roles={roles}
      disabled={disabled}
      onChange={(role_id) => onChange({ ...x, role_id })}
    />
  );
}

/** メッセージ 1 つに、絵文字とロールの組を並べる（#236）。 */
function ReactionRoleFields({
  id,
  trigger: t,
  guildId,
  roles,
  emojiList,
  disabled,
  onChange,
}: {
  id: string;
  trigger: ReactionRoles;
  guildId: string;
  roles: AutomationOptions["roles"] | null;
  emojiList: string;
  disabled: boolean;
  onChange: (next: ReactionRoles) => void;
}) {
  return (
    <>
      <div className="field">
        <span className="field-name" id={`${id}-remove`}>
          外したらロールも外す
        </span>
        <BoolSeg
          labelledBy={`${id}-remove`}
          value={t.remove}
          onChange={(remove) => !disabled && onChange({ ...t, remove })}
        />
      </div>
      <MessageLinkField
        id={`${id}-message`}
        guildId={guildId}
        channelId={t.channel_id}
        messageId={t.message_id}
        placeholder="https://discord.com/channels/…"
        disabled={disabled}
        onChange={(at) => onChange({ ...t, ...at })}
      />
      <ol className="sched-text auto-roles">
        {t.roles.map((r, i) => {
          const set = (next: Partial<typeof r>) =>
            onChange({
              ...t,
              roles: t.roles.map((x, j) => (j === i ? { ...x, ...next } : x)),
            });
          return (
            <li key={i} className="auto-role" aria-label={`${i + 1} 組目`}>
              <EmojiField
                id={`${id}-r${i}-emoji`}
                label="絵文字"
                value={r.emoji}
                placeholder="👍"
                list={emojiList}
                disabled={disabled}
                onChange={(emoji) => set({ emoji })}
              />
              <RoleField
                id={`${id}-r${i}-role`}
                value={r.role_id}
                roles={roles}
                disabled={disabled}
                onChange={(role_id) => set({ role_id })}
              />
              <button
                type="button"
                className="icon-btn"
                title="この組を外す"
                aria-label={`${i + 1} 組目を外す`}
                disabled={disabled || t.roles.length <= 1}
                onClick={() =>
                  onChange({ ...t, roles: t.roles.filter((_, j) => j !== i) })
                }
              >
                <Icon.close />
              </button>
            </li>
          );
        })}
      </ol>
      <div className="sched-text sched-add">
        <button
          type="button"
          className="btn btn-sm"
          disabled={disabled || t.roles.length >= AUTOMATION_REACTION_ROLES_MAX}
          onClick={() =>
            onChange({ ...t, roles: [...t.roles, { emoji: "", role_id: "" }] })
          }
        >
          <Icon.plus size={14} />
          絵文字とロールの組
        </button>
      </div>
    </>
  );
}

/** メッセージの指定。空と、読めない書きかけは、そのまま message_id に持つ。 */
function MessageLinkField({
  id,
  guildId,
  channelId,
  messageId,
  placeholder,
  disabled,
  onChange,
}: {
  id: string;
  guildId: string;
  channelId: string;
  messageId: string;
  placeholder: string;
  disabled: boolean;
  onChange: (at: { channel_id: string; message_id: string }) => void;
}) {
  return (
    <div className="field sched-text">
      <label htmlFor={id}>メッセージのリンク</label>
      <input
        id={id}
        className="input mono"
        value={
          isId(messageId)
            ? `https://discord.com/channels/${guildId}/${channelId}/${messageId}`
            : messageId
        }
        placeholder={placeholder}
        disabled={disabled}
        onChange={(e) => {
          const text = e.target.value;
          const link = parseMessageLink(text);
          onChange(
            link?.guild_id === guildId
              ? { channel_id: link.channel_id, message_id: link.message_id }
              : { channel_id: channelId, message_id: text.trim() ? text : "" },
          );
        }}
      />
      <p className="field-hint">
        Discord
        でメッセージを右クリック（長押し）して「メッセージリンクをコピー」で取れます。
      </p>
    </div>
  );
}

function RoleField({
  id,
  value,
  roles,
  disabled,
  onChange,
}: {
  id: string;
  value: string;
  roles: AutomationOptions["roles"] | null;
  disabled: boolean;
  onChange: (roleId: string) => void;
}) {
  const role = roles?.find((r) => r.id === value);
  return (
    <div className="field">
      <label htmlFor={id}>ロール</label>
      <Select
        id={id}
        value={value}
        disabled={disabled || roles === null}
        onValueChange={onChange}
      >
        <option value="">
          {roles === null ? "読み込み中…" : "選んでください"}
        </option>
        {value && roles !== null && !role && (
          <option value={value}>見つからないロール（{value}）</option>
        )}
        {(roles ?? []).map((r) => (
          <option key={r.id} value={r.id} disabled={r.problem !== null}>
            {r.problem
              ? `@${r.name}（${ROLE_PROBLEMS[r.problem]}）`
              : `@${r.name}`}
          </option>
        ))}
      </Select>
      {role?.above_bot && (
        <p className="field-hint">
          このロールは bot のロールより上にあるので、今は変えられません。Discord
          のサーバー設定で、bot のロールをこれより上に動かしてください。
        </p>
      )}
    </div>
  );
}

function EmojiField({
  id,
  label,
  value,
  placeholder,
  list,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  placeholder: string;
  list: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="input"
        list={list}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value.trim())}
      />
    </div>
  );
}
