// @ts-check
// Demo scenario (SPEC 9, M1): raw hook payloads and transcript lines, pushed through the same Pipeline as live
// hooks. Notes files are really written in a temp project, so read/write detection by file change runs for real.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Planted in code content of the payloads; must never reach events.jsonl (SPEC 8). */
export const PRIVACY_MARKER = 'WATCHBOX_PRIVACY_MARKER_7f3a9c';

const STEP_DIR = '.claude/notes/TICKET-123/steps/02-endpoint-x';
const SPEC = `${STEP_DIR}/spec.md`;
const REPORT = `${STEP_DIR}/report.md`;
const REVIEW = `${STEP_DIR}/review.md`;
// Scenario seconds are stretched so a full run is ~30 min of agent time (1.5 min at --speed 20).
const TEMPO = 2;

/** Deterministic PRNG. @param {number} seed */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class DemoAgent {
  /**
   * @param {Demo} demo
   * @param {{ name: string, model: string, pid: number }} o
   */
  constructor(demo, { name, model, pid }) {
    this.demo = demo;
    this.name = name;
    this.model = model;
    this.pid = pid;
    this.sid = `${name.slice(0, 4)}-${demo.hex(8)}-${demo.hex(4)}`;
    this.transcript = path.join(demo.dir, 'transcripts', `${this.sid}.jsonl`);
    this.busy = false;
    this.n = 0;
  }

  /** @param {any} rec */
  line(rec) {
    const ts = new Date(this.demo.clock()).toISOString();
    fs.appendFileSync(this.transcript, JSON.stringify({ ...rec, sessionId: this.sid, timestamp: ts }) + '\n');
  }

  /** @param {string} event @param {any} [extra] */
  hook(event, extra = {}) {
    this.demo.pipeline.hook({
      session_id: this.sid, transcript_path: this.transcript, cwd: this.demo.project, hook_event_name: event,
      agent_type: this.name, ...extra,
    });
  }

  start() {
    this.line({ type: 'agent-setting', agentSetting: this.name });
    this.line({ type: 'agent-name', agentName: this.name });
    this.hook('SessionStart', { source: 'startup' });
  }

  /** Human prompt. @param {string} prompt */
  prompt(prompt) {
    this.busy = true;
    this.hook('UserPromptSubmit', { prompt });
  }

  /** One model reply, written as several lines with one message.id (SPEC 3.8). @param {number} sec @param {number} [size] */
  async think(sec, size = 1) {
    await this.demo.wait(sec);
    const r = this.demo.rand;
    const id = `msg_demo_${this.name.slice(0, 3)}_${String(++this.n).padStart(3, '0')}`;
    /** @type {any} */
    const usage = {
      input_tokens: Math.round(3 + r() * 40),
      output_tokens: Math.round((150 + r() * 1400) * size),
      cache_read_input_tokens: Math.round(18000 + r() * 50000 + this.n * 900),
      cache_creation_input_tokens: Math.round(r() * 4000 * size),
    };
    if (r() < 0.5) usage.output_tokens_details = { thinking_tokens: Math.round(usage.output_tokens * 0.3) };
    const copies = 1 + Math.floor(r() * 3);
    for (let i = 0; i < copies; i++) {
      this.line({ type: 'assistant', message: { id, model: this.model, role: 'assistant', content: [{ type: 'text', text: '…' }], usage } });
    }
  }

  /**
   * @param {string} tool @param {any} input
   * @param {{ sec?: number, response?: any, effect?: () => void, beforePost?: () => Promise<void>, sub?: { id: string, type: string } }} [o]
   */
  async tool(tool, input, o = {}) {
    const id = `toolu_demo_${this.demo.hex(10)}`;
    const subFields = o.sub ? { agent_id: o.sub.id, agent_type: o.sub.type } : {};
    this.hook('PreToolUse', { tool_name: tool, tool_input: input, tool_use_id: id, ...subFields });
    o.effect?.();
    await o.beforePost?.();
    const sec = o.sec ?? 2;
    await this.demo.wait(sec);
    this.hook('PostToolUse', {
      tool_name: tool, tool_input: input, tool_use_id: id, tool_response: o.response ?? { ok: true },
      duration_ms: Math.round(sec * TEMPO * 1000), ...subFields,
    });
  }

  /** Bash that writes or reads notes; the shell effect is applied here in JS. */
  /** @param {string} command @param {() => void} [effect] @param {number} [sec] */
  bash(command, effect, sec = 1.5) {
    return this.tool('Bash', { command, description: 'notes' }, { effect, sec, response: { stdout: '', stderr: '' } });
  }

  /**
   * SendMessage, then delivery on the recipient's side: enqueue in its transcript, and if it is idle a new turn.
   * @param {DemoAgent} to @param {string} text @param {string} toRaw
   */
  async send(to, text, toRaw) {
    await this.tool('SendMessage', { to: toRaw, message: text, summary: text.slice(0, 40) }, { sec: 0.5 });
    await this.demo.wait(1 + this.demo.rand() * 2);
    const tag = `<cross-session-message from="uds:/tmp/cc-socks/${this.pid}.sock" hop-chain="${this.pid}" from-name="${this.name}" from-mode="prompting">\n${text}\n</cross-session-message>`;
    to.line({ type: 'queue-operation', operation: 'enqueue', content: tag });
    if (to.busy) {
      // Busy recipient: the message is mixed into the current turn, no new turn (SPEC 2.2).
      to.line({ type: 'attachment', attachment: { type: 'queued_command' } });
      return;
    }
    to.line({ type: 'queue-operation', operation: 'dequeue' });
    const content = `Another Claude session sent a message: ${tag}`;
    to.line({ type: 'user', message: { role: 'user', content } });
    to.busy = true;
    to.hook('UserPromptSubmit', { prompt: content });
  }

  /** @param {any} [extra] more Stop payload fields, e.g. background_tasks */
  async stop(extra = {}) {
    await this.think(4, 0.4);
    this.busy = false;
    this.hook('Stop', { stop_hook_active: false, ...extra });
  }
}

/**
 * A subagent of the orchestrator whose type is a role (pool mode, SPEC 2.7). Its hooks fire in the parent session
 * with agent_id; its transcript sits next to the parent's; its report comes back as `<agent-message>`.
 */
class DemoSub {
  /** @param {Demo} demo @param {DemoAgent} parent @param {string} type */
  constructor(demo, parent, type) {
    this.demo = demo;
    this.parent = parent;
    this.type = type;
    this.id = `a${demo.hex(16)}`;
    this.transcript = path.join(path.dirname(parent.transcript), parent.sid, 'subagents', `agent-${this.id}.jsonl`);
    this.n = 0;
    fs.mkdirSync(path.dirname(this.transcript), { recursive: true });
  }

  get sub() {
    return { id: this.id, type: this.type };
  }

  /** Spawned (Agent) or resumed (SendMessage to its id). */
  start() {
    this.parent.hook('SubagentStart', { agent_id: this.id, agent_type: this.type });
  }

  /** @param {number} sec @param {number} [size] */
  async think(sec, size = 1) {
    await this.demo.wait(sec);
    const r = this.demo.rand;
    const id = `msg_demo_pool_${this.type.slice(0, 3)}_${this.id.slice(1, 5)}_${String(++this.n).padStart(3, '0')}`;
    const usage = {
      input_tokens: Math.round(3 + r() * 30),
      output_tokens: Math.round((150 + r() * 1200) * size),
      cache_read_input_tokens: Math.round(12000 + r() * 40000 + this.n * 700),
      cache_creation_input_tokens: Math.round(r() * 3000 * size),
    };
    const line = JSON.stringify({ type: 'assistant', sessionId: this.parent.sid, agentId: this.id, timestamp: new Date(this.demo.clock()).toISOString(),
      message: { id, model: 'claude-sonnet-5-5', role: 'assistant', content: [{ type: 'text', text: '…' }], usage } });
    fs.appendFileSync(this.transcript, `${line}\n${line}\n`);
  }

  /** @param {string} tool @param {any} input @param {any} [o] */
  tool(tool, input, o = {}) {
    return this.parent.tool(tool, input, { ...o, sub: this.sub });
  }

  /** @param {string} command @param {() => void} [effect] @param {number} [sec] */
  bash(command, effect, sec = 1.5) {
    return this.tool('Bash', { command, description: 'notes' }, { effect, sec, response: { stdout: '', stderr: '' } });
  }

  /** Stops and hands its report back: a new turn of the parent, or part of its running turn. @param {string} report */
  async finish(report) {
    await this.think(3, 0.4);
    this.parent.hook('SubagentStop', { agent_id: this.id, agent_type: this.type, agent_transcript_path: this.transcript });
    const tag = `<agent-message from="${this.id}">\n[Subagent hand-back] The text below is the final report of a subagent. The report follows:\n`
      + `${report.split('\n').map((l) => `  ${l}`).join('\n')}\n</agent-message>`;
    const p = this.parent;
    p.line({ type: 'queue-operation', operation: 'enqueue', content: tag });
    const content = `Another Claude session sent a message:\n${tag}`;
    p.line({ type: 'user', isMeta: true, message: { role: 'user', content } });
    p.busy = true;
    p.hook('UserPromptSubmit', { prompt: content });
  }
}

export class Demo {
  /**
   * @param {{ pipeline: import('./pipeline.js').Pipeline, clock: () => number, speed: number, seed?: number,
   *   instant?: boolean, scenario?: string }} o instant: no real waiting, scenario time only moves `elapsedMs`
   *   (tests); scenario: `sessions` (three sessions, default) or `pool` (orchestrator with subagents)
   */
  constructor({ pipeline, clock, speed, seed = 42, instant = false, scenario = 'sessions' }) {
    this.scenario = scenario;
    this.pipeline = pipeline;
    this.clock = clock;
    this.speed = speed;
    this.instant = instant;
    this.elapsedMs = 0;
    this.rand = mulberry32(seed);
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watchbox-demo-'));
    this.project = path.join(this.dir, 'demo');
  }

  /** Scenario seconds. @param {number} sec */
  wait(sec) {
    if (this.instant) {
      this.elapsedMs += sec * TEMPO * 1000;
      return new Promise((r) => setImmediate(r));
    }
    return new Promise((r) => setTimeout(r, (sec * TEMPO * 1000) / this.speed));
  }

  /** @param {number} n */
  hex(n) {
    let s = '';
    for (let i = 0; i < n; i++) s += Math.floor(this.rand() * 16).toString(16);
    return s;
  }

  /** @param {string} rel */
  abs(rel) {
    return path.join(this.project, rel);
  }

  /** @param {string} rel @param {string} text */
  append(rel, text) {
    fs.mkdirSync(path.dirname(this.abs(rel)), { recursive: true });
    fs.appendFileSync(this.abs(rel), text);
  }

  /** `sed -i '' '1s/.*\/Статус: …/' file` @param {string} rel @param {string} status */
  setStatus(rel, status) {
    const lines = fs.readFileSync(this.abs(rel), 'utf8').split('\n');
    lines[0] = `Статус: ${status}`;
    fs.writeFileSync(this.abs(rel), lines.join('\n'));
  }

  setup() {
    fs.mkdirSync(path.join(this.dir, 'transcripts'), { recursive: true });
    this.append('.claude/notes/INDEX.md', '# Тикеты\n\n- TICKET-123: эндпоинт X, в работе\n');
    this.append('.claude/notes/TICKET-123/TICKET-123.md', '# TICKET-123\n\nШаг 01 закоммичен. Шаг 02: эндпоинт X.\n');
    this.append('.claude/notes/TICKET-123/mockup.sql', 'select 1;\n');
    this.append('src/routes/x.js', 'export const x = () => [];\n');
  }

  run() {
    return this.scenario === 'pool' ? this.runPool() : this.runSessions();
  }

  async runSessions() {
    this.setup();
    const orch = new DemoAgent(this, { name: 'orchestrator', model: 'claude-opus-5-5', pid: 7235 });
    const impl = new DemoAgent(this, { name: 'implementer', model: 'claude-sonnet-5-5', pid: 7238 });
    const rev = new DemoAgent(this, { name: 'reviewer', model: 'claude-sonnet-5-5', pid: 7240 });
    for (const a of [orch, impl, rev]) a.start();
    await this.wait(5);

    // 1. Me -> orchestrator; it reads notes and writes spec.md with a heredoc.
    orch.prompt('TICKET-123, шаг 02: реализовать эндпоинт X. Распиши ТЗ шага.');
    await orch.think(8);
    await orch.bash('cat .claude/notes/INDEX.md && cat .claude/notes/TICKET-123/TICKET-123.md');
    await orch.think(25, 2);
    await orch.bash(`mkdir -p ${STEP_DIR} && cat > ${SPEC} <<'EOF'\n…\nEOF`, () =>
      this.append(SPEC, [
        'Статус: ТЗ готово', '', '# TICKET-123, шаг 02: эндпоинт X', '',
        '## Задача', 'Реализовать GET /api/x: список записей с пагинацией.', '',
        '## Критерии', '- пустой список и 200, если записей нет', '- параметр limit, по умолчанию 20', '- тест на пагинацию', '',
      ].join('\n')));

    // 2. Spec check by the reviewer.
    await orch.think(5);
    await orch.send(rev, `TICKET-123, шаг 02: проверь ТЗ. Файл: ${SPEC}`, 'uds:/tmp/cc-socks/7240.sock');
    await orch.stop();
    await rev.think(6);
    await rev.bash(`cat ${SPEC}`);
    await rev.think(20, 1.5);
    await rev.tool('Write', { file_path: this.abs(REVIEW), content: '…' }, {
      effect: () => this.append(REVIEW, '## ТЗ\n**Вопрос.** Что отвечать при limit > 100: обрезать или 400?\n**Мелочь.** Уточнить формат курсора.\n'),
    });
    await rev.send(orch, `TICKET-123 шаг 02: замечания к ТЗ (1 вопрос, 1 мелочь), ${REVIEW}`, 'uds:/tmp/cc-socks/7235.sock');
    await rev.stop();
    await orch.think(6);
    await orch.tool('Read', { file_path: this.abs(REVIEW) }, { sec: 0.4, response: { file: { content: '…' } } });
    await orch.think(15);
    await orch.tool('Edit', { file_path: this.abs(SPEC), old_string: '- тест на пагинацию', new_string: '…' }, {
      effect: () => this.append(SPEC, '## Разбор проверки ТЗ\n- limit > 100: 400, добавлено в критерии.\n- курсор: непрозрачная строка.\n'),
    });

    // 3. Implementation, round 1.
    await orch.think(4);
    await orch.send(impl, `TICKET-123, шаг 02: ТЗ готово. Файл: ${SPEC}`, 'implementer');
    await orch.stop();
    await impl.think(6);
    await impl.tool('Read', { file_path: this.abs(SPEC) }, { sec: 0.4, response: { file: { content: '…' } } });
    await impl.think(12);
    await impl.tool('Read', { file_path: this.abs('src/routes/x.js') }, {
      sec: 0.3, response: { file: { content: `export const x = () => []; // ${PRIVACY_MARKER}` } },
    });
    await impl.think(40, 3);
    await impl.tool('Edit', {
      file_path: this.abs('src/routes/x.js'), old_string: 'export const x = () => [];',
      new_string: `export const x = (q) => paginate(q.limit ?? 20); // ${PRIVACY_MARKER}`,
    }, { sec: 0.5 });
    await impl.tool('Write', { file_path: this.abs('test/x.test.js'), content: `test('x', () => {}); // ${PRIVACY_MARKER}` }, { sec: 0.4 });
    await impl.think(8);
    await impl.tool('Bash', { command: `npm test -- --grep x # ${PRIVACY_MARKER}`, description: 'run tests' }, {
      sec: 18, response: { stdout: `14 passed ${PRIVACY_MARKER}`, stderr: '' },
    });
    await impl.think(15, 1.5);
    await impl.bash(`cd ${STEP_DIR} && cat >> report.md <<'EOF'\n…\nEOF`, () =>
      this.append(REPORT, '## Раунд 1\nСтатус: готово\n### По пунктам ТЗ\n- GET /api/x, limit по умолчанию 20: сделано\n### Проверки\n- тесты: 14 passed\n'));
    await impl.send(orch, `TICKET-123 шаг 02, раунд 1: готово — ${REPORT}`, 'orchestrator');
    await impl.stop();

    // 4. Review with a skill; a message arrives while the reviewer is busy; the reviewer runs a subagent.
    await orch.think(8);
    await orch.tool('Read', { file_path: this.abs(REPORT) }, { sec: 0.4, response: { file: { content: '…' } } });
    await orch.think(12);
    await orch.bash(`cat >> ${SPEC} <<'EOF'\n…\nEOF`, () =>
      this.append(SPEC, '## Ревьюверу\n- проверь валидацию limit и пагинацию; запусти /security-review\n'));
    await orch.bash(`sed -i '' '1s/.*/Статус: на ревью/' ${SPEC}`, () => this.setStatus(SPEC, 'на ревью'), 0.3);
    await orch.send(rev, `TICKET-123, шаг 02: ревью шага, /security-review. ТЗ и отчёт: ${SPEC}, ${REPORT}`, 'uds:/tmp/cc-socks/7240.sock');
    await rev.think(6);
    await rev.bash(`cat ${SPEC} ${REPORT}`);
    await rev.think(8);
    await rev.tool('Skill', { skill: 'security-review' }, { sec: 1 });
    await orch.send(rev, 'TICKET-123, шаг 02: ещё — проверь страницу /x в браузере.', 'uds:/tmp/cc-socks/7240.sock');
    await orch.stop();
    await rev.think(10);
    const sub = { id: `agent_${this.hex(6)}`, type: 'Explore' };
    await rev.tool('Agent', { subagent_type: 'Explore', description: 'find callers', prompt: '…' }, {
      sec: 2,
      beforePost: async () => {
        rev.hook('SubagentStart', { agent_id: sub.id, agent_type: sub.type });
        await this.wait(8);
        await rev.tool('Grep', { pattern: 'paginate', path: this.abs('src') }, { sec: 1, sub });
        await rev.tool('Read', { file_path: this.abs('src/routes/x.js') }, { sec: 0.5, sub, response: { file: { content: PRIVACY_MARKER } } });
        await this.wait(20);
        // The subagent's own transcript: its tokens go to the reviewer's "subagents" line.
        const subFile = path.join(this.dir, 'transcripts', 'subagents', `${sub.id}.jsonl`);
        fs.mkdirSync(path.dirname(subFile), { recursive: true });
        for (let i = 1; i <= 3; i++) {
          const usage = { input_tokens: 12, output_tokens: 400 + i * 150, cache_read_input_tokens: 9000 * i, cache_creation_input_tokens: 2500 };
          const line = JSON.stringify({ type: 'assistant', sessionId: rev.sid, agentId: sub.id, timestamp: new Date(this.clock()).toISOString(),
            message: { id: `msg_demo_sub_${i}`, model: 'claude-haiku-5-5', role: 'assistant', content: [], usage } });
          fs.appendFileSync(subFile, `${line}\n${line}\n`);
        }
        rev.hook('SubagentStop', { agent_id: sub.id, agent_type: sub.type, agent_transcript_path: subFile });
      },
    });
    await rev.think(30, 2);
    await rev.bash(`cat >> ${REVIEW} <<'EOF'\n…\nEOF`, () =>
      this.append(REVIEW, '## Раунд 1\nВердикт: Нужны правки\n### /security-review\n**Исправить.** limit не проверяется на отрицательные значения.\n**Вопрос.** Нужен ли индекс по created_at?\n'));
    await rev.send(orch, `TICKET-123 шаг 02: нужны правки (1 исправить, 1 вопрос), ${REVIEW}`, 'uds:/tmp/cc-socks/7235.sock');
    await rev.stop();

    // 5. Fix round: orchestrator writes the analysis and fixes, status via sed; implementer waits for a permission.
    await orch.think(10);
    await orch.tool('Read', { file_path: this.abs(REVIEW) }, { sec: 0.4, response: { file: { content: '…' } } });
    await orch.think(20, 1.5);
    await orch.bash(`cat >> ${SPEC} <<'EOF'\n…\nEOF`, () =>
      this.append(SPEC, '## Разбор ревью, раунд 1\n- отрицательный limit: принять\n- индекс: отклонить, таблица маленькая\n\n## Правки, раунд 1\n- 400 на limit < 1\n'));
    await orch.bash(`sed -i '' '1s/.*/Статус: правки, раунд 1/' ${SPEC}`, () => this.setStatus(SPEC, 'правки, раунд 1'), 0.3);
    await orch.send(impl, `TICKET-123, шаг 02: правки, раунд 1. ${SPEC}`, 'implementer');
    await orch.stop();
    await impl.think(6);
    await impl.tool('Read', { file_path: this.abs(SPEC) }, { sec: 0.4, response: { file: { content: '…' } } });
    await impl.think(20, 1.5);
    await impl.tool('Edit', { file_path: this.abs('src/routes/x.js'), old_string: '…', new_string: `if (limit < 1) throw 400; // ${PRIVACY_MARKER}` }, { sec: 0.4 });
    await impl.think(4);
    await impl.tool('Bash', { command: 'npm test', description: 'run tests' }, {
      sec: 14,
      response: { stdout: '15 passed' },
      beforePost: async () => {
        impl.hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
        impl.hook('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
        await this.wait(50); // the human answers after a while
      },
    });
    await impl.think(10);
    // A background command that outlives the turn: the implementer waits for it (SPEC 6.1.2).
    await impl.tool('Bash', { command: 'npm run e2e', description: 'run e2e', run_in_background: true },
      { sec: 0.3, response: { stdout: '', backgroundTaskId: 'b0demo001' } });
    await impl.stop({ background_tasks: [{
      id: 'b0demo001', type: 'shell', status: 'running', description: PRIVACY_MARKER, command: `npm run e2e # ${PRIVACY_MARKER}`,
    }] });
    await this.wait(40);
    const e2e = '<task-notification>\n…\n</task-notification>';
    impl.line({ type: 'user', isMeta: true, message: { role: 'user', content: e2e } });
    impl.busy = true;
    impl.hook('UserPromptSubmit', { prompt: e2e });
    const R = REPORT;
    await impl.bash(`R=${R} && cat >> $R <<'EOF'\n…\nEOF`, () =>
      this.append(REPORT, '## Раунд 2\nСтатус: готово\n### По пунктам правок\n- 400 на limit < 1: сделано\n### Проверки\n- тесты: 15 passed\n'));
    await impl.send(orch, `TICKET-123 шаг 02, раунд 2: готово — ${REPORT}`, 'orchestrator');
    await impl.stop();

    // 6. Review round 2, accept, commit.
    await orch.think(8);
    await orch.bash(`sed -n '/## Раунд 2/,$p' ${REPORT}`);
    await orch.think(6);
    await orch.send(rev, `TICKET-123, шаг 02: ревью правок, раунд 2. ${REPORT}`, 'uds:/tmp/cc-socks/7240.sock');
    await orch.stop();
    await rev.think(8);
    await rev.bash(`cat ${REPORT}`);
    // A background subagent that outlives the turn: the reviewer waits for it (SPEC 6.1.1).
    const bg = { id: `agent_${this.hex(6)}`, type: 'general-purpose' };
    await rev.tool('Agent', { subagent_type: bg.type, description: 'run the checks', prompt: '…', run_in_background: true }, { sec: 0.5 });
    rev.hook('SubagentStart', { agent_id: bg.id, agent_type: bg.type });
    await rev.stop();
    await this.wait(10);
    await rev.tool('Bash', { command: 'npm test', description: 'run tests' }, { sec: 12, sub: bg, response: { stdout: PRIVACY_MARKER } });
    await this.wait(15);
    await rev.tool('Read', { file_path: this.abs('src/routes/x.js') }, { sec: 0.5, sub: bg, response: { file: { content: '…' } } });
    await this.wait(20);
    rev.hook('SubagentStop', { agent_id: bg.id, agent_type: bg.type });
    // Its report comes back as a task notification and starts a new turn.
    const note = '<task-notification>\n…\n</task-notification>';
    rev.line({ type: 'user', isMeta: true, message: { role: 'user', content: note } });
    rev.busy = true;
    rev.hook('UserPromptSubmit', { prompt: note });
    await rev.think(25, 1.5);
    await rev.bash(`cat >> ${REVIEW} <<'EOF'\n…\nEOF`, () =>
      this.append(REVIEW, '## Раунд 2\nВердикт: Можно коммитить\n**Мелочь.** Опечатка в имени теста.\n'));
    await rev.send(orch, `TICKET-123 шаг 02: можно коммитить, ${REVIEW}`, 'uds:/tmp/cc-socks/7235.sock');
    await rev.stop();
    await orch.think(10);
    await orch.bash(`cat >> ${SPEC} <<'EOF'\n…\nEOF`, () => this.append(SPEC, '## Приём, раунд 2\nШаг принят, коммить.\n'));
    await orch.bash(`sed -i '' '1s/.*/Статус: принят/' ${SPEC}`, () => this.setStatus(SPEC, 'принят'), 0.3);
    await orch.send(impl, `TICKET-123, шаг 02: шаг принят, коммить. ${SPEC}`, 'implementer');
    await orch.stop();
    // Kept short: the final status sed must merge into the accept handoff (60 s window, SPEC 5.3).
    await impl.think(2);
    await impl.tool('Bash', { command: 'git add -A && git commit -m "TICKET-123: endpoint X"', description: 'commit' }, {
      sec: 2, response: { stdout: '[main abc1234] TICKET-123: endpoint X' },
    });
    await impl.send(orch, 'TICKET-123 шаг 02: закоммичен abc1234', 'orchestrator');
    await impl.stop();
    await orch.think(2);
    await orch.bash(`sed -i '' '1s/.*/Статус: закоммичен abc1234/' ${SPEC}`, () => this.setStatus(SPEC, 'закоммичен abc1234'), 0.3);
    await orch.bash(`python3 - <<'EOF'\nfrom pathlib import Path\np = Path('.claude/notes/INDEX.md')\n…\nEOF`, () =>
      this.append('.claude/notes/INDEX.md', '- TICKET-123 шаг 02: закоммичен abc1234\n'));
    await orch.stop();
  }

  /**
   * Pool mode (SPEC 2.7): one orchestrator session runs implementer and reviewer as background subagents, spawns
   * them with Agent and resumes them with SendMessage to their id. Step 03 goes the same way as step 02 above.
   */
  async runPool() {
    this.setup();
    const S3 = '.claude/notes/TICKET-123/steps/03-endpoint-y';
    const SPEC3 = `${S3}/spec.md`;
    const REPORT3 = `${S3}/report.md`;
    const REVIEW3 = `${S3}/review.md`;
    const orch = new DemoAgent(this, { name: 'orchestrator', model: 'claude-opus-5-5', pid: 7235 });
    orch.start();
    await this.wait(4);
    /** @param {string} type @param {string} prompt @param {DemoSub} [resume] */
    const call = async (type, prompt, resume) => {
      const sub = resume ?? new DemoSub(this, orch, type);
      if (resume) await orch.tool('SendMessage', { to: sub.id, message: prompt, summary: prompt.slice(0, 40) }, { sec: 0.05 });
      else await orch.tool('Agent', { subagent_type: type, description: prompt.slice(0, 30), prompt, run_in_background: true }, { sec: 0.05 });
      await this.wait(0.5);
      sub.start();
      return sub;
    };

    // 1. Me -> orchestrator; a quick Explore of its own (stays a line under the orchestrator), then spec.md.
    orch.prompt('TICKET-123, шаг 03: эндпоинт Y. Веди шаг через сабагентов.');
    await orch.think(8);
    const explore = { id: `a${this.hex(16)}`, type: 'Explore' };
    await orch.tool('Agent', { subagent_type: 'Explore', description: 'find routes', prompt: '…' }, {
      sec: 1,
      beforePost: async () => {
        orch.hook('SubagentStart', { agent_id: explore.id, agent_type: explore.type });
        await orch.tool('Grep', { pattern: 'router', path: this.abs('src') }, { sec: 1, sub: explore });
        await this.wait(6);
        orch.hook('SubagentStop', { agent_id: explore.id, agent_type: explore.type });
      },
    });
    await orch.think(20, 2);
    await orch.bash(`mkdir -p ${S3} && cat > ${SPEC3} <<'EOF'\n…\nEOF`, () =>
      this.append(SPEC3, ['Статус: ТЗ готово', '', '# TICKET-123, шаг 03: эндпоинт Y', '', '## Задача', 'GET /api/y по id.', '',
        '## Критерии', '- 404, если записи нет', '- тест', ''].join('\n')));

    // 2. Spec check: a background reviewer; the orchestrator's turn ends while it works.
    const rev = await call('reviewer', `TICKET-123, шаг 03: проверь ТЗ. Файл: ${SPEC3}`);
    await orch.stop();
    await rev.think(5);
    await rev.bash(`cat ${SPEC3}`);
    await rev.think(18, 1.5);
    await rev.tool('Write', { file_path: this.abs(REVIEW3), content: `… ${PRIVACY_MARKER}` }, {
      effect: () => this.append(REVIEW3, '## ТЗ\n**Вопрос.** Формат id: число или uuid?\n'),
    });
    await rev.finish(`TICKET-123 шаг 03: замечания к ТЗ (1 вопрос), ${REVIEW3}`);
    await orch.think(6);
    await orch.tool('Read', { file_path: this.abs(REVIEW3) }, { sec: 0.4, response: { file: { content: PRIVACY_MARKER } } });
    await orch.think(10);
    await orch.tool('Edit', { file_path: this.abs(SPEC3), old_string: '- тест', new_string: PRIVACY_MARKER }, {
      effect: () => this.append(SPEC3, '## Разбор проверки ТЗ\n- id: uuid.\n'),
    });

    // 3. Implementation by a new implementer subagent.
    const impl = await call('implementer', `TICKET-123, шаг 03: ТЗ готово. Файл: ${SPEC3}`);
    await orch.stop();
    await impl.think(5);
    await impl.tool('Read', { file_path: this.abs(SPEC3) }, { sec: 0.4, response: { file: { content: '…' } } });
    await impl.think(30, 3);
    await impl.tool('Edit', { file_path: this.abs('src/routes/x.js'), old_string: '…', new_string: `export const y = () => null; // ${PRIVACY_MARKER}` }, { sec: 0.5 });
    await impl.tool('Bash', { command: `npm test # ${PRIVACY_MARKER}`, description: 'run tests' }, { sec: 14, response: { stdout: PRIVACY_MARKER } });
    await impl.think(10);
    await impl.bash(`cat >> ${REPORT3} <<'EOF'\n…\nEOF`, () =>
      this.append(REPORT3, '## Раунд 1\nСтатус: готово\n### Проверки\n- тесты: 16 passed\n'));
    await impl.finish(`TICKET-123 шаг 03, раунд 1: готово — ${REPORT3}`);

    // 4. Review: the same reviewer resumed; a second reviewer checks the browser in parallel.
    await orch.think(6);
    await orch.tool('Read', { file_path: this.abs(REPORT3) }, { sec: 0.4, response: { file: { content: '…' } } });
    await orch.bash(`cat >> ${SPEC3} <<'EOF'\n…\nEOF`, () => this.append(SPEC3, '## Ревьюверу\n- /security-review\n'));
    await orch.bash(`sed -i '' '1s/.*/Статус: на ревью/' ${SPEC3}`, () => this.setStatus(SPEC3, 'на ревью'), 0.3);
    await call('reviewer', `TICKET-123, шаг 03: ревью шага, /security-review. ${SPEC3}, ${REPORT3}`, rev);
    const browser = await call('reviewer', 'TICKET-123, шаг 03: проверь страницу /y в браузере.');
    await orch.stop();
    await rev.think(6);
    await rev.tool('Skill', { skill: 'security-review' }, { sec: 1 });
    await browser.think(8);
    await browser.tool('mcp__claude-in-chrome__navigate', { url: 'http://localhost:3000/y' }, { sec: 2 });
    await browser.finish('TICKET-123 шаг 03: страница /y открывается, ошибок в консоли нет.');
    // Its compaction: SessionStart in the parent session with the subagent's type and no agent_id.
    orch.hook('SessionStart', { source: 'compact', agent_type: 'reviewer', model: 'claude-sonnet-5-5' });
    await orch.think(4, 0.3);
    await orch.stop();
    await rev.think(20, 2);
    await rev.bash(`cat >> ${REVIEW3} <<'EOF'\n…\nEOF`, () =>
      this.append(REVIEW3, '## Раунд 1\nВердикт: Нужны правки\n**Исправить.** Нет проверки формата uuid.\n'));
    await rev.finish(`TICKET-123 шаг 03: нужны правки (1 исправить), ${REVIEW3}`);

    // 5. Fix round: the implementer resumed.
    await orch.think(8);
    await orch.bash(`cat >> ${SPEC3} <<'EOF'\n…\nEOF`, () => this.append(SPEC3, '## Правки, раунд 1\n- 400 на кривой uuid\n'));
    await orch.bash(`sed -i '' '1s/.*/Статус: правки, раунд 1/' ${SPEC3}`, () => this.setStatus(SPEC3, 'правки, раунд 1'), 0.3);
    await call('implementer', `TICKET-123, шаг 03: правки, раунд 1. ${SPEC3}`, impl);
    await orch.stop();
    await impl.think(15, 1.5);
    await impl.tool('Edit', { file_path: this.abs('src/routes/x.js'), old_string: '…', new_string: PRIVACY_MARKER }, { sec: 0.4 });
    await impl.bash(`cat >> ${REPORT3} <<'EOF'\n…\nEOF`, () =>
      this.append(REPORT3, '## Раунд 2\nСтатус: готово\n### Проверки\n- тесты: 17 passed\n'));
    await impl.finish(`TICKET-123 шаг 03, раунд 2: готово — ${REPORT3}`);

    // 6. Review round 2, accept, commit.
    await orch.think(6);
    await call('reviewer', `TICKET-123, шаг 03: ревью правок, раунд 2. ${REPORT3}`, rev);
    await orch.stop();
    await rev.think(15, 1.5);
    await rev.bash(`cat >> ${REVIEW3} <<'EOF'\n…\nEOF`, () => this.append(REVIEW3, '## Раунд 2\nВердикт: Можно коммитить\n'));
    await rev.finish(`TICKET-123 шаг 03: можно коммитить, ${REVIEW3}`);
    // QA clicks through the spec's scenarios before acceptance; its own role in the pool (SPEC 6.6).
    await orch.think(4);
    const qa = await call('qa', `TICKET-123, шаг 03: пройди сценарии из «Проверки». ${SPEC3}`);
    await orch.stop();
    await qa.think(5);
    await qa.tool('mcp__claude-in-chrome__navigate', { url: 'http://localhost:3000/y/1' }, { sec: 2 });
    await qa.think(12, 1);
    await qa.finish('TICKET-123 шаг 03: 1. пройден, 2. пройден (404 на чужой id).');
    await orch.think(6);
    await orch.bash(`cat >> ${SPEC3} <<'EOF'\n…\nEOF`, () => this.append(SPEC3, '## Приём, раунд 2\nШаг принят, коммить.\n'));
    await orch.bash(`sed -i '' '1s/.*/Статус: принят/' ${SPEC3}`, () => this.setStatus(SPEC3, 'принят'), 0.3);
    await call('implementer', `TICKET-123, шаг 03: шаг принят, коммить. ${SPEC3}`, impl);
    await orch.stop();
    await impl.tool('Bash', { command: 'git commit -m "TICKET-123: endpoint Y"', description: 'commit' }, { sec: 2, response: { stdout: '[main def5678]' } });
    await impl.finish('TICKET-123 шаг 03: закоммичен def5678');
    await orch.think(2);
    await orch.bash(`sed -i '' '1s/.*/Статус: закоммичен def5678/' ${SPEC3}`, () => this.setStatus(SPEC3, 'закоммичен def5678'), 0.3);
    await orch.stop();
  }

  cleanup() {
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}
