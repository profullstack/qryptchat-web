/**
 * `qc`: qrypt.chat in the terminal, on hqtui.
 *
 *   ┌ Chats ──────┐┌ alice ─────────────── 2 people · ML-KEM-1024 ┐
 *   │▸ alice     2││ ── Tue 6 Oct ──                              │
 *   │  team chat  ││ alice  14:02                                 │
 *   │             ││   shipped it 🚀                              │
 *   │             ││ you  14:03                                   │
 *   │             ││   🔥                                         │
 *   │             ││ alice is typing…                             │
 *   │             ││ ▏Message                                     │
 *   └─────────────┘└──────────────────────────────────────────────┘
 *    ENTER send  CTRL+E emoji  TAB chats  PGUP scroll      ● live
 *
 * Composer commands: /msg @name [text] starts (or reopens) a direct chat with
 * anyone on qrypt.chat, IRC-style (/dm, /query and /new too; `n` in the list
 * types it for you), /voice posts a fresh end-to-end encrypted PairUX room,
 * /archive and /unarchive file the open chat away, /archived flips the list
 * between your chats and the archived ones (also Ctrl+O; `a` in the list).
 * /names (who is here) and /list (your chats) answer IRC-style in the
 * transcript, shown only to you and never sent.
 * @mentions complete like x.com and IRC: type @ and optionally the start of a
 * name, then Tab (again to cycle, Shift+Tab back); the line above the composer
 * lists the matches as you type. Tab outside an @name still switches panes.
 * The chat list reloads every 15 s as well as on live events, so it never
 * goes stale if the events stream drops.
 *
 * The view is a pure function of one state object (render() below), so tests
 * draw the real layout with renderToText. The controller (runTui) owns the
 * network: conversations, decrypted messages, sending, and the SSE stream.
 */
import { createApp, createImageStore, drawIcon, drawRichText, editText, emojify, insertText, stringWidth, truncate, widgets, wrap } from '@profullstack/hqtui';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { configDir } from './config.js';
import { notify } from './notify.js';
import { newVoiceRoomLink, parseSlashCommand, PAIRUX_URL, voiceMessage } from '../lib/chat/voice.js';
import { listLines, namesLines } from '../lib/chat/irc.js';
import { CHAT_LIST_EVENTS, MEMBERSHIP_EVENTS } from '../lib/chat/membership-events.js';
import { completeMention, matchMentions, mentionAt, mentionCandidates, mentionHint } from '../lib/chat/mentions.js';

const SIDEBAR = 30;

export function initialState(me) {
	return {
		me,
		conversations: [],
		selected: 0,
		activeId: null,
		messages: {},
		unread: {},
		typing: {},
		focus: 'compose',
		field: { value: '', cursor: 0 },
		picker: null,
		recent: [],
		scrollBack: 0,
		status: 'connecting',
		notice: '',
		loading: true,
		showArchived: false,
		mention: null,
	};
}

/** The people @ can complete in the open chat. */
const mentionPeople = (state) => mentionCandidates(state.conversations.find((c) => c.id === state.activeId)?.participants, state.me?.id);

/** The @name being typed and who it could be, or null: drawn above the composer. */
export function mentionSuggestions(state) {
	if (state.focus !== 'compose' || !state.activeId) return null;
	const cycle = state.mention;
	if (cycle && cycle.value === state.field.value && cycle.cursor === state.field.cursor) return { query: cycle.query, matches: cycle.matches, index: cycle.index };
	const at = mentionAt(state.field.value, state.field.cursor);
	return at ? { query: at.query, matches: matchMentions(mentionPeople(state), at.query), index: -1 } : null;
}

/** Tab (dir 1) or Shift+Tab (dir -1) in the composer: true when it completed an @name. */
export function tabComplete(state, dir = 1) {
	const done = completeMention(state.field.value, state.field.cursor, mentionPeople(state), state.mention, dir);
	if (!done) return false;
	state.field = { value: done.value, cursor: done.cursor };
	state.mention = done.cycle;
	return true;
}

/** The chats the sidebar shows: archived ones only in the archived view. */
export const listed = (state) => state.conversations.filter((c) => !!c.is_archived === !!state.showArchived);

/** How often the chat list is reloaded, so it never goes stale if the live stream drops. */
export const CHAT_LIST_REFRESH_MS = 15_000;

/**
 * The open chat is checked this often for a new newest message, so it updates
 * even when the live events stream is down or silently dropped.
 */
export const OPEN_CHAT_POLL_MS = 5_000;

/**
 * Whether the open chat needs a reload: its newest message id changed since
 * the last check. The first check for a chat only records the id.
 */
export function openChatChanged(seen, chatId, latestId) {
	const had = seen.has(chatId);
	const before = seen.get(chatId);
	seen.set(chatId, latestId);
	return had && latestId !== before;
}

/** Chats that are new or have newer activity in `next` than in `prev` (by updated_at). */
export function chatsWithNews(prev, next) {
	const seen = new Map(prev.map((c) => [c.id, c.updated_at ?? '']));
	return next.filter((c) => !seen.has(c.id) || (c.updated_at ?? '') > seen.get(c.id)).map((c) => c.id);
}

/** Composer slash commands the TUI handles itself; anything else is sent as typed. */
export const SLASH_COMMANDS = ['voice', 'archive', 'unarchive', 'archived', 'names', 'list', 'msg', 'dm', 'query', 'new'];

/** The slash commands that start a direct chat: /msg @name [first message]. */
export const NEW_CHAT_COMMANDS = ['msg', 'dm', 'query', 'new'];

/** "/msg @alice hi there" args as { who: '@alice', text: 'hi there' }. */
export function parseNewChat(args) {
	const m = /^(\S+)(?:\s+([\s\S]*))?$/.exec(String(args ?? '').trim());
	return m ? { who: m[1], text: (m[2] ?? '').trim() } : null;
}

const pad2 = (n) => String(n).padStart(2, '0');
const timeOf = (iso) => {
	const d = new Date(iso);
	return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
const dayOf = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

/** A stable colour per sender, so a busy group stays readable. */
function nameColor(theme, key) {
	const palette = [theme.accent, theme.info, theme.success, theme.warning, theme.secondary, theme.primary];
	let h = 0;
	for (const ch of key) h = (h * 31 + ch.codePointAt(0)) >>> 0;
	return palette[h % palette.length];
}

/** The transcript as display lines for a given width, oldest first. */
export function transcriptLines(messages, width, theme) {
	const lines = [];
	let day = '';
	let last = null;
	for (const m of messages) {
		const d = dayOf(m.at);
		if (d !== day) {
			day = d;
			const label = ` ${d} `;
			const side = Math.max(2, Math.floor((width - stringWidth(label)) / 2));
			lines.push({ text: `${'─'.repeat(side)}${label}${'─'.repeat(Math.max(0, width - side - stringWidth(label)))}`, fg: theme.border });
			last = null;
		}
		const sameRun = last && last.senderId === m.senderId && new Date(m.at) - new Date(last.at) < 5 * 60 * 1000;
		if (!sameRun) {
			lines.push({
				spans: [
					{ text: `${m.emoji ? `${m.emoji} ` : ''}${m.mine ? 'you' : m.sender}`, fg: m.mine ? theme.primary : nameColor(theme, m.senderId || m.sender), bold: true },
					...(m.pronouns && !m.mine ? [{ text: ` ${m.pronouns}`, fg: theme.muted }] : []),
					{ text: `  ${timeOf(m.at)}`, fg: theme.muted },
				],
			});
		}
		if (m.replyTo) {
			const who = m.replyTo.name ? `${m.replyTo.name}: ` : '';
			lines.push({ text: truncate(`  ┃ ${who}${m.replyTo.snippet}`, width), fg: theme.muted });
		}
		for (const part of String(m.text ?? '').split('\n')) {
			for (const line of wrap(part, Math.max(4, width - 2))) lines.push({ text: `  ${line}`, fg: theme.foreground });
		}
		if (m.reactions?.length) {
			const summary = m.reactions.map((r) => `${r.emoji}${r.count > 1 ? ` ${r.count}` : ''}`).join('  ');
			lines.push({ text: truncate(`  ${summary}`, width), fg: m.reactions.some((r) => r.mine) ? theme.accent : theme.muted });
		}
		last = m;
	}
	return lines;
}

function drawTranscript(surface, state) {
	const theme = surface.theme;
	const messages = state.messages[state.activeId] || [];
	if (!state.activeId) {
		const hint = state.loading ? 'Loading your chats…' : state.conversations.length ? 'Pick a chat on the left, or type /msg @name to start one.' : 'No chats yet. Type /msg @name to message someone.';
		surface.text(1, 1, hint, { fg: theme.muted });
		return;
	}
	if (!messages.length) {
		surface.text(1, 1, 'No messages yet. Say hello 👋', { fg: theme.muted });
		return;
	}
	const lines = transcriptLines(messages, surface.width, theme);
	const start = Math.max(0, lines.length - surface.height - state.scrollBack);
	// Newest at the bottom, just above the composer, like every chat app.
	const top = Math.max(0, surface.height - (lines.length - start));
	for (let y = top; y < surface.height; y++) {
		const line = lines[start + y - top];
		if (!line) break;
		// Emoji draw as our OpenEmoji artwork on terminals that show images (HD).
		if (line.spans) {
			let x = 0;
			for (const span of line.spans) x += drawRichText(surface, x, y, span.text, { fg: span.fg, attrs: span.bold ? 1 : 0 }, state.images);
		} else {
			drawRichText(surface, 0, y, truncate(line.text, surface.width), { fg: line.fg }, state.images);
		}
	}
	if (state.scrollBack > 0) {
		const hint = ` ↓ ${state.scrollBack} more `;
		surface.text(Math.max(0, surface.width - stringWidth(hint)), surface.height - 1, hint, { fg: theme.background, bg: theme.accent });
	}
}

/** Draw the whole screen for a state. Pure: callbacks are passed in. */
export function render({ ui, width, height, theme }, state, on = {}) {
	const active = state.conversations.find((c) => c.id === state.activeId);
	const typingNames = Object.values(state.typing[state.activeId] || {}).map((t) => t.name);
	const mention = mentionSuggestions(state);

	ui.row({ size: 1 }, (bar) => {
		bar.draw((s) => {
			const t = s.theme;
			s.fillRect(0, 0, s.width, 1, { bg: t.surface ?? t.background });
			const brand = { fg: t.background, bg: t.primary, attrs: 1 };
			let x = s.text(0, 0, ' ', brand);
			x += drawIcon(s, x, 0, 'lock', state.images, '🔒', brand);
			x += s.text(x, 0, ' qrypt.chat ', brand);
			x += s.text(x, 0, `  @${state.me?.username ?? '?'}`, { fg: t.foreground, bg: t.surface ?? t.background });
			if (state.notice) s.text(x + 2, 0, truncate(state.notice, Math.max(0, s.width - x - 16)), { fg: t.warning, bg: t.surface ?? t.background });
			const live = { live: ['●', 'live', t.success], connecting: ['◌', 'connecting', t.warning], offline: ['○', 'offline', t.danger] }[state.status] ?? ['○', state.status, t.muted];
			const label = `${live[0]} ${live[1]} `;
			s.text(s.width - stringWidth(label), 0, label, { fg: live[2], bg: t.surface ?? t.background });
		});
	});

	ui.row({ size: 'fill' }, (row) => {
		const listWidth = Math.min(SIDEBAR, Math.max(18, Math.floor(width * 0.3)));
		const chats = listed(state);
		const archivedCount = state.conversations.filter((c) => c.is_archived).length;
		const listTitle = state.showArchived ? `Archived (${archivedCount})` : archivedCount ? `Chats · ${archivedCount} archived` : 'Chats';
		row.panel({ title: truncate(listTitle, Math.max(4, listWidth - 4)), size: listWidth, borderColor: state.focus === 'list' ? theme?.borderFocused : undefined }, (p) => {
			// hqtui's list declares a badge but does not draw it, so the unread
			// count is laid out here: name on the left, ●N flush right.
			const inner = Math.max(4, listWidth - 5); // borders, padding, scrollbar
			p.list({
				items: chats.map((c) => {
					const unread = state.unread[c.id] || 0;
					const tag = unread ? ` ●${unread > 99 ? '99+' : unread}` : '';
					const name = truncate(c.title, inner - stringWidth(tag));
					return {
						label: `${name}${' '.repeat(Math.max(0, inner - stringWidth(name) - stringWidth(tag)))}${tag}`,
						color: unread ? theme?.accent : undefined,
					};
				}),
				selected: state.selected,
				followSelection: true,
				scrollbar: true,
				// One click opens a chat: no select-then-double-click.
				onSelectRow: (i) => on.open?.(i),
				onActivateRow: (i) => on.open?.(i),
			});
		});
		const people = active?.participants?.length ?? 0;
		row.panel(
			{
				title: active?.title ?? 'qc',
				subtitle: active ? `${people} ${people === 1 ? 'person' : 'people'} · ML-KEM-1024` : 'end-to-end encrypted',
				borderColor: state.focus === 'compose' ? theme?.borderFocused : undefined,
			},
			(p) => {
				p.draw((s) => {
					drawTranscript(s, state);
					p.ctx.hit({ rect: s.hitRect(), onScroll: (delta) => on.scroll?.(-delta) });
				}, { size: 'fill' });
				p.label(
					mention
						? mentionHint(mention.matches, mention.query, mention.index)
						: typingNames.length
							? `${typingNames.join(', ')} ${typingNames.length === 1 ? 'is' : 'are'} typing…`
							: ' ',
					{ size: 1 },
				);
				p.textInput({
					value: state.field.value,
					cursor: state.field.cursor,
					placeholder: active ? `Message ${active.title}  (@name Tab, Ctrl+E emoji, /msg @name for a new chat)` : '/msg @name to start a chat',
					focused: state.focus === 'compose' && !state.picker,
					size: 1,
				});
			},
		);
	});

	ui.statusBar({
		items: [
			{ key: 'Enter', label: state.focus === 'list' ? 'open' : 'send' },
			{ key: 'Ctrl+E', label: 'emoji' },
			{ key: 'Tab', label: state.focus === 'list' ? 'compose' : mention?.matches.length ? 'complete @' : 'chats' },
			{ key: 'PgUp', label: 'scroll' },
			...(state.focus === 'list' ? [{ key: 'n', label: 'new chat' }, { key: 'a', label: state.showArchived ? 'unarchive' : 'archive' }] : []),
			{ key: 'Ctrl+O', label: state.showArchived ? 'chats' : 'archived' },
			{ key: 'Ctrl+C', label: 'quit' },
		],
		size: 1,
	});

	if (state.picker) {
		const size = widgets.emojiPickerSize(10, 7);
		ui.emojiPicker({
			state: state.picker,
			recent: state.recent,
			x: Math.min(Math.max(0, width - size.width - 1), Math.min(SIDEBAR, Math.floor(width * 0.3)) + 1),
			y: Math.max(0, height - size.height - 3),
			onChange: (s) => on.pickerChange?.(s),
			onPick: (e) => on.pick?.(e),
			onClose: () => on.pickerClose?.(),
		});
	}
}

const recentFile = () => join(configDir(), 'recent-emoji.json');
function loadRecent() {
	try {
		const list = JSON.parse(readFileSync(recentFile(), 'utf8'));
		return Array.isArray(list) ? list.filter((c) => typeof c === 'string').slice(0, 30) : [];
	} catch {
		return [];
	}
}
function saveRecent(list) {
	try {
		writeFileSync(recentFile(), JSON.stringify(list), { mode: 0o600 });
	} catch {
		// recents are a convenience
	}
}

/** Run the full-screen client until Ctrl+C. */
const KEY_MISMATCH = "Keys don't match your account, so new messages can't decrypt. If your history reads here, run qc keys publish; else qc login from a browser that reads your chats.";

export async function runTui(client, { initialChat } = {}) {
	const state = initialState(client.me);
	state.recent = loadRecent();
	const abort = new AbortController();
	// Focus reports let HD images be redrawn after a tmux window switch or reattach.
	const app = await createApp({ quitKeys: ['ctrl+c'], focusNavigation: false, focusEvents: true });
	const redraw = () => app.invalidate();
	// HD: our OpenEmoji/OpenIcon PNGs as real images where the terminal can show
	// them. Kitty, Ghostty, WezTerm and iTerm2 are detected locally; over SSH or
	// in tmux say which: QC_HD=1 (Kitty/Ghostty) or QC_HD=wezterm (WezTerm/iTerm2).
	const env = process.env.QC_HD && !process.env.HQTUI_IMAGES ? { ...process.env, HQTUI_IMAGES: process.env.QC_HD } : process.env;
	state.images = createImageStore({ write: (seq) => app.terminal.write(seq), onReady: redraw, env });
	// WezTerm/iTerm2 (QC_HD=wezterm) draw images after each frame; a no-op for Kitty.
	state.images.attach(app);
	const note = (msg, { sticky = false } = {}) => {
		state.notice = msg;
		redraw();
		if (msg && !sticky) setTimeout(() => {
			if (state.notice === msg) {
				state.notice = '';
				redraw();
			}
		}, 6000);
	};

	// A stray console line would tear the screen; the crypto is already muted.
	for (const m of ['log', 'info', 'warn', 'error', 'debug']) console[m] = () => {};

	/** When each chat's messages were last loaded, so the poll skips a chat just refreshed. */
	const loadedAt = new Map();
	const freshAt = (id) => loadedAt.get(id) || 0;
	/** Newest raw message id per chat, from the last load or poll. */
	const latestSeen = new Map();

	async function loadMessages(id) {
		try {
			loadedAt.set(id, Date.now());
			const { messages, latestId } = await client.messages(id, { limit: 100 });
			latestSeen.set(id, latestId);
			// Local /names and /list answers stay put between reloads.
			const local = (state.messages[id] || []).filter((m) => m.local);
			state.messages[id] = local.length ? [...messages, ...local].sort((a, b) => String(a.at).localeCompare(String(b.at))) : messages;
			redraw();
		} catch (err) {
			note(`Could not load messages: ${err.message}`);
		}
	}

	let keysChecked = false;

	let listLoading = false;

	/** Reload the chat list. `periodic` is the background refresh: quiet on errors, and it catches news the live stream missed. */
	async function loadConversations({ periodic = false } = {}) {
		if (listLoading) return;
		listLoading = true;
		try {
			const before = state.activeId;
			const prev = state.conversations;
			state.conversations = await client.conversations();
			state.loading = false;
			if (periodic) {
				for (const id of chatsWithNews(prev, state.conversations)) {
					if (id === state.activeId) loadMessages(id);
					else {
						delete state.messages[id];
						// While live, the events stream already counted it.
						if (state.status !== 'live' && prev.some((c) => c.id === id)) state.unread[id] = (state.unread[id] || 0) + 1;
					}
				}
			}
			const chats = listed(state);
			if (!state.activeId && chats.length) {
				const want = initialChat ? chats.findIndex((c) => c.id === initialChat || c.title.toLowerCase().includes(String(initialChat).toLowerCase())) : 0;
				openAt(Math.max(0, want));
			} else {
				state.selected = Math.max(0, chats.findIndex((c) => c.id === before));
			}
			// The events stream joins every chat's live room itself, so unread
			// counts arrive without loading each chat (which tripped the rate limit).
			redraw();
			if (!keysChecked) {
				keysChecked = true;
				if ((await client.keyCheck()) === 'mismatch') note(KEY_MISMATCH, { sticky: true });
			}
		} catch (err) {
			state.loading = false;
			if (!periodic || err.status === 401) note(err.status === 401 ? 'Session ended: run qc login' : `Could not load chats: ${err.message}`);
		} finally {
			listLoading = false;
		}
	}

	function openAt(i) {
		const c = listed(state)[i];
		if (!c) return;
		state.selected = i;
		state.activeId = c.id;
		state.unread[c.id] = 0;
		state.scrollBack = 0;
		if (!state.messages[c.id]) loadMessages(c.id);
		redraw();
	}

	let typingSent = 0;
	function typed() {
		if (!state.activeId) return;
		const now = Date.now();
		if (now - typingSent > 3000) {
			typingSent = now;
			client.typing(state.activeId, true);
		}
	}

	function toggleArchivedView() {
		state.showArchived = !state.showArchived;
		const chats = listed(state);
		state.selected = Math.max(0, chats.findIndex((c) => c.id === state.activeId));
		if (!state.showArchived && !chats.length) note('No chats here yet.');
		if (state.showArchived && !chats.length) note('Nothing archived. Press a on a chat (or type /archive) to archive it.');
		redraw();
	}

	/** Archive or unarchive a chat for this user; it moves to the other list. */
	async function setArchived(chat, on) {
		try {
			await client.archive(chat.id, on);
			chat.is_archived = on;
			const chats = listed(state);
			state.selected = Math.max(0, Math.min(state.selected, chats.length - 1));
			note(on ? `Archived ${chat.title} (Ctrl+O shows archived chats)` : `${chat.title} is back in your chats`);
		} catch (err) {
			note(`Could not ${on ? 'archive' : 'unarchive'}: ${err.message}`);
		}
	}

	/** Open a chat already in state.conversations, switching to the archived view if that is where it is. */
	function openById(id) {
		const chat = state.conversations.find((c) => c.id === id);
		if (!chat) return;
		state.showArchived = !!chat.is_archived;
		openAt(listed(state).findIndex((c) => c.id === id));
		state.focus = 'compose';
	}

	/** /msg @name [text]: find the person, open (or reuse) your direct chat, send the text if any. */
	async function startChat(args) {
		const want = parseNewChat(args);
		if (!want) return note('Usage: /msg @name [message]  (a username, or a name only one person has)');
		note(`Looking up ${want.who}…`, { sticky: true });
		try {
			const chat = await client.startDirect(want.who);
			if (!state.conversations.some((c) => c.id === chat.id)) state.conversations = [chat, ...state.conversations];
			openById(chat.id);
			note(`Chat with ${chat.title} is open`);
			if (want.text) {
				state.field = { value: want.text, cursor: want.text.length };
				await send({ text: true });
			}
		} catch (err) {
			note(err.message, { sticky: err.status === 409 });
		}
		redraw();
	}

	/** A slash command typed in the composer; true when it was one. */
	function runSlash(raw) {
		const cmd = parseSlashCommand(raw, SLASH_COMMANDS);
		if (!cmd) return false;
		const active = state.conversations.find((c) => c.id === state.activeId);
		state.field = { value: '', cursor: 0 };
		if (NEW_CHAT_COMMANDS.includes(cmd.name)) startChat(cmd.args);
		else if (cmd.name === 'archived') toggleArchivedView();
		else if (!active) note('Pick a chat first');
		else if (cmd.name === 'names' || cmd.name === 'list') {
			// IRC-style, answered from the loaded chat list and shown only here.
			const lines = cmd.name === 'names' ? namesLines(active, active.title) : listLines(state.conversations, (c) => c.title);
			const at = new Date().toISOString();
			const local = { id: `local-${Date.now()}`, senderId: 'qc', sender: `qc /${cmd.name}`, local: true, text: lines.join('\n'), at };
			state.messages[active.id] = [...(state.messages[active.id] || []), local];
			state.scrollBack = 0;
		}
		else if (cmd.name === 'voice') {
			// Made here (src/lib/chat/voice.js) and sent inside the encrypted message.
			const url = newVoiceRoomLink(process.env.PAIRUX_API_URL || PAIRUX_URL);
			state.field = { value: voiceMessage(url), cursor: 0 };
			send({ raw: true }).then(() => note('Voice room posted; open the link in a browser to join', { sticky: false }));
		} else setArchived(active, cmd.name === 'archive');
		redraw();
		return true;
	}

	/** raw: send exactly as typed (no :shortcodes:); text: plain text, never a slash command. */
	async function send({ raw = false, text: plain = false } = {}) {
		if (!raw && !plain && runSlash(state.field.value)) return;
		const text = raw ? state.field.value.trim() : emojify(state.field.value.trim(), { mode: 'emoji' });
		if (!text || !state.activeId) return;
		const id = state.activeId;
		state.field = { value: '', cursor: 0 };
		state.scrollBack = 0;
		const pending = { id: `pending-${Date.now()}`, senderId: client.me?.id, sender: 'you', mine: true, text, at: new Date().toISOString() };
		state.messages[id] = [...(state.messages[id] || []), pending];
		redraw();
		try {
			const { skipped } = await client.send(id, text);
			if (skipped) note(`${skipped} participant(s) have no key yet and will not see this`);
			client.typing(id, false);
			typingSent = 0;
			await loadMessages(id);
		} catch (err) {
			state.messages[id] = (state.messages[id] || []).filter((m) => m !== pending);
			state.field = { value: text, cursor: text.length };
			note(`Not sent: ${err.message}`);
		}
	}

	const handlers = {
		select: (i) => {
			state.selected = i;
			redraw();
		},
		open: (i) => {
			openAt(i);
			state.focus = 'compose';
		},
		scroll: (delta) => {
			state.scrollBack = Math.max(0, state.scrollBack + delta * 3);
			redraw();
		},
		pickerChange: (s) => {
			state.picker = s;
			redraw();
		},
		pick: (e) => {
			state.field = insertText(state.field, e.char);
			state.recent = [e.char, ...state.recent.filter((c) => c !== e.char)].slice(0, 30);
			saveRecent(state.recent);
			state.picker = null;
			typed();
			redraw();
		},
		pickerClose: () => {
			state.picker = null;
			redraw();
		},
	};

	app.on('key', (event) => {
		if (state.picker) return; // the picker's own key handler has it
		if (event.key === 'ctrl+e') {
			state.picker = widgets.createEmojiPicker(state.recent);
		} else if ((event.key === 'tab' || event.key === 'shift+tab') && state.focus === 'compose' && tabComplete(state, event.key === 'tab' ? 1 : -1)) {
			typed();
		} else if (event.key === 'tab' || event.key === 'shift+tab' || (event.key === 'escape' && state.focus === 'compose')) {
			state.focus = state.focus === 'list' ? 'compose' : 'list';
		} else if (event.key === 'pageup') {
			handlers.scroll(4);
		} else if (event.key === 'pagedown') {
			handlers.scroll(-4);
		} else if (event.key === 'ctrl+n' || event.key === 'alt+down') {
			openAt(Math.min(listed(state).length - 1, state.selected + 1));
		} else if (event.key === 'ctrl+p' || event.key === 'alt+up') {
			openAt(Math.max(0, state.selected - 1));
		} else if (event.key === 'ctrl+o') {
			toggleArchivedView();
		} else if (event.key === 'ctrl+r') {
			loadConversations();
			if (state.activeId) loadMessages(state.activeId);
		} else if (state.focus === 'list') {
			if (event.key === 'up' || event.key === 'k') state.selected = Math.max(0, state.selected - 1);
			else if (event.key === 'down' || event.key === 'j') state.selected = Math.min(listed(state).length - 1, state.selected + 1);
			else if (event.key === 'enter' || event.key === 'right' || event.key === 'l') handlers.open(state.selected);
			else if (event.key === 'n') {
				state.field = { value: '/msg @', cursor: 6 };
				state.focus = 'compose';
			} else if (event.key === 'a') {
				const c = listed(state)[state.selected];
				if (c) setArchived(c, !c.is_archived);
			}
		} else if (event.key === 'enter') {
			send();
		} else if (event.key === 'up' && !state.field.value) {
			handlers.scroll(1);
		} else if (event.key === 'down' && !state.field.value) {
			handlers.scroll(-1);
		} else {
			const next = editText(state.field, event);
			if (next) {
				if (next.value !== state.field.value) typed();
				state.field = next;
			}
		}
		redraw();
	});
	app.on('paste', (event) => {
		if (state.picker || state.focus !== 'compose') return;
		state.field = insertText(state.field, event.text);
		redraw();
	});
	const listTimer = setInterval(() => loadConversations({ periodic: true }), CHAT_LIST_REFRESH_MS);
	listTimer.unref?.();

	// Poll the open chat: the events stream is the fast path, this is the one
	// that never misses. Quiet on errors (a 429 or a blip just waits a turn).
	let polling = false;
	const pollTimer = setInterval(async () => {
		const id = state.activeId;
		if (!id || polling || Date.now() - freshAt(id) < OPEN_CHAT_POLL_MS) return;
		polling = true;
		try {
			if (openChatChanged(latestSeen, id, await client.latestMessageId(id)) && id === state.activeId) await loadMessages(id);
		} catch {
			// next tick
		} finally {
			polling = false;
		}
	}, OPEN_CHAT_POLL_MS);
	pollTimer.unref?.();

	app.on('exit', () => {
		clearInterval(listTimer);
		clearInterval(pollTimer);
		state.images?.clear();
		abort.abort();
	});

	app.render((args) => render(args, state, handlers));

	loadConversations();
	client
		.events(
			({ type, data }) => {
				if (type === 'NEW_MESSAGE') {
					const id = data?.message?.conversation_id;
					if (!id) return;
					// The terminal may be behind another window, so even the open chat alerts.
					if (data.message.sender_id !== client.me?.id) {
						const chat = state.conversations.find((c) => c.id === id);
						notify('qrypt.chat', `new message${chat ? ` in ${chat.title}` : ''}`);
					}
					if (id === state.activeId) loadMessages(id);
					else {
						if (data.message.sender_id !== client.me?.id) state.unread[id] = (state.unread[id] || 0) + 1;
						delete state.messages[id];
					}
					// Float the chat with news to the top.
					const i = state.conversations.findIndex((c) => c.id === id);
					if (i > 0) {
						const [c] = state.conversations.splice(i, 1);
						state.conversations.unshift(c);
						state.selected = Math.max(0, listed(state).findIndex((x) => x.id === state.activeId));
					}
					if (i === -1) loadConversations();
					if (data.message.sender_id !== client.me?.id) delete (state.typing[id] || {})[data.message.sender_id];
				} else if (type === 'USER_TYPING' && data?.conversationId) {
					const room = (state.typing[data.conversationId] ||= {});
					if (data.isTyping) {
						room[data.userId] = { name: data.displayName || data.username || 'someone', until: Date.now() + 6000 };
						setTimeout(() => {
							if (room[data.userId]?.until <= Date.now()) {
								delete room[data.userId];
								redraw();
							}
						}, 6100);
					} else delete room[data.userId];
				} else if (CHAT_LIST_EVENTS.has(type)) {
					// Made, joined, left, or archived on another device: reload the list now.
					if (type === MEMBERSHIP_EVENTS.LEFT && data?.userId === client.me?.id && data?.conversationId === state.activeId) state.activeId = null;
					loadConversations();
				}
				redraw();
			},
			{
				signal: abort.signal,
				onStatus: (s) => {
					state.status = s;
					redraw();
				},
			},
		)
		.catch((err) => note(err.message));

	await app.start();
	clearInterval(listTimer);
	clearInterval(pollTimer);
	abort.abort();
}
