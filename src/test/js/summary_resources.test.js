const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');

const { document, window } = parseHTML(
  '<!doctype html><html><body><div data-ai-agent-root="true"><div class="ai-md-src" data-md="not rendered"></div></div></body></html>',
  { location: { href: 'https://jenkins.example/job/test/1/' } }
);

global.document = document;
global.window = window;

const {
  appendDelta,
  buildApprovalUrl,
  initLiveView,
  isSafeUrl,
  renderEvent,
  sanitizeHtml
} = require('../../main/resources/io/jenkins/plugins/aiagentjob/AiAgentRunAction/summary_resources.js');

test('CommonJS export does not initialize page rendering', function () {
  assert.equal(document.querySelector('.ai-md-src').innerHTML, '');
});

test('approval URL preserves invocation and encodes approval parameters', function () {
  const result = new URL(buildApprovalUrl(
    'https://jenkins.example/job/test/1/ai-agent/deny?invocation=7',
    'approval id',
    'needs review & retry'
  ));

  assert.equal(result.searchParams.get('invocation'), '7');
  assert.equal(result.searchParams.get('id'), 'approval id');
  assert.equal(result.searchParams.get('reason'), 'needs review & retry');
});

test('rendered links accept only safe protocols', function () {
  const baseUrl = 'https://jenkins.example/job/test/1/';

  assert.equal(isSafeUrl('/artifact/report.html', true, baseUrl), true);
  assert.equal(isSafeUrl('https://example.com/report', true, baseUrl), true);
  assert.equal(isSafeUrl('mailto:owner@example.com', true, baseUrl), true);
  assert.equal(isSafeUrl('javascript:alert(1)', true, baseUrl), false);
  assert.equal(isSafeUrl('data:text/html,unsafe', true, baseUrl), false);
});

test('rendered images reject mailto and non-web protocols', function () {
  const baseUrl = 'https://jenkins.example/job/test/1/';

  assert.equal(isSafeUrl('https://example.com/image.png', false, baseUrl), true);
  assert.equal(isSafeUrl('mailto:owner@example.com', false, baseUrl), false);
  assert.equal(isSafeUrl('file:///etc/passwd', false, baseUrl), false);
});

test('sanitizer removes unsafe markup and preserves permitted content', function () {
  const output = document.createElement('div');
  output.innerHTML = sanitizeHtml(
    '<p onclick="alert(1)">Safe <a href="javascript:alert(1)" title="blocked">link</a>'
      + '<a href="https://example.com" onclick="alert(1)">allowed</a>'
      + '<img src="data:image/svg+xml,unsafe" alt="unsafe" onerror="alert(1)">'
      + '<script>alert(1)</script></p>'
  );

  const links = output.querySelectorAll('a');
  assert.equal(output.querySelector('p').hasAttribute('onclick'), false);
  assert.equal(links[0].hasAttribute('href'), false);
  assert.equal(links[0].getAttribute('title'), 'blocked');
  assert.equal(links[1].getAttribute('href'), 'https://example.com');
  assert.equal(links[1].hasAttribute('onclick'), false);
  assert.equal(output.querySelector('img').hasAttribute('src'), false);
  assert.equal(output.querySelector('img').getAttribute('alt'), 'unsafe');
  assert.equal(output.querySelector('script'), null);
  assert.match(output.textContent, /Safe linkallowedalert\(1\)/);
});

test('assistant delta rerenders accumulated markdown in latest assistant event', function () {
  const container = document.createElement('div');
  container.insertAdjacentHTML('beforeend', renderEvent({
    category: 'assistant',
    label: 'Assistant',
    content: 'Hello'
  }));

  assert.equal(appendDelta(container, {
    category: 'assistant',
    delta: true,
    content: ' **world**'
  }), true);

  const assistant = container.querySelector('.ai-msg-content-assistant');
  assert.equal(assistant.getAttribute('data-md'), 'Hello **world**');
  assert.equal(assistant.textContent, 'Hello world');
  assert.match(assistant.innerHTML, /<strong>world<\/strong>/);
});

test('thinking delta appends text only to latest thinking event', function () {
  const container = document.createElement('div');
  container.insertAdjacentHTML('beforeend', renderEvent({
    category: 'assistant',
    label: 'Assistant',
    content: 'Answer'
  }));
  container.insertAdjacentHTML('beforeend', renderEvent({
    category: 'thinking',
    label: 'Thinking',
    content: 'First'
  }));

  assert.equal(appendDelta(container, {
    category: 'thinking',
    delta: true,
    content: ' second'
  }), true);

  const thinking = container.querySelector('.ai-thinking-text');
  assert.equal(thinking.getAttribute('data-content'), 'First second');
  assert.equal(thinking.textContent, 'First second');
  assert.equal(appendDelta(container, {
    category: 'assistant',
    delta: true,
    content: ' ignored'
  }), false);
});

test('completed tool event renders both input and output when expanded', function () {
  const container = document.createElement('div');
  container.insertAdjacentHTML('beforeend', renderEvent({
    category: 'tool_result',
    label: 'bash',
    toolInput: 'check-project --mode focused',
    toolOutput: '8 checks passed'
  }));

  const sections = container.querySelectorAll('.ai-tool-section-content');
  assert.equal(sections.length, 2);
  assert.equal(sections[0].textContent, 'check-project --mode focused');
  assert.equal(sections[1].textContent, '8 checks passed');
  assert.match(container.querySelector('summary').textContent, /check-project --mode focused/);
});

test('unpacked Marked bundle renders GFM and sanitizes unsafe links', function (t) {
  const bundlePath = path.resolve(__dirname, '../../main/webapp/js/bundles/marked.umd.js');
  if (!fs.existsSync(bundlePath)) {
    t.skip('marked bundle not unpacked; run mvn process-resources');
    return;
  }

  const browserGlobal = {};
  vm.runInNewContext(fs.readFileSync(bundlePath, 'utf8'), browserGlobal);
  window.marked = browserGlobal.marked;

  try {
    assert.equal(typeof window.marked.parse, 'function');

    const container = document.createElement('div');
    container.insertAdjacentHTML('beforeend', renderEvent({
      category: 'assistant',
      label: 'Assistant',
      content: [
        '# Summary',
        '',
        '| Check | Result |',
        '| --- | --- |',
        '| Build | `pass` |',
        '',
        '[docs](https://example.com/docs) [unsafe](javascript:alert(1)) <script>alert(1)</script>'
      ].join('\n')
    }));

    const assistant = container.querySelector('.ai-msg-content-assistant');
    assert.equal(assistant.querySelector('h1').textContent, 'Summary');
    assert.equal(assistant.querySelectorAll('th').length, 2);
    assert.equal(assistant.querySelector('td code').textContent, 'pass');

    const links = assistant.querySelectorAll('a');
    assert.equal(links.length, 2);
    assert.equal(links[0].getAttribute('href'), 'https://example.com/docs');
    assert.equal(links[1].hasAttribute('href'), false);
    assert.equal(assistant.querySelector('script'), null);

    assert.equal(appendDelta(container, {
      category: 'assistant',
      delta: true,
      content: '\n\nStatus: **done**'
    }), true);
    assert.match(assistant.innerHTML, /<strong>done<\/strong>/);
  } finally {
    delete window.marked;
  }
});

function createLiveCardDom() {
  const card = document.createElement('div');
  card.className = 'ai-invocation-card';
  card.innerHTML = [
    '<div class="ai-invocation-details">',
    '  <div class="ai-invocation-summary">',
    '    <button type="button" class="ai-invocation-title">Invocation #1</button>',
    '    <span class="ai-invocation-summary-meta">',
    '      <span class="ai-agent-summary-exit-badge"></span>',
    '    </span>',
    '  </div>',
    '  <div class="ai-conv"',
    '       data-ai-agent-root="true"',
    '       data-live="true"',
    '       data-progressive-events-url="ai-agent/progressiveEvents?invocation=1"',
    '       data-approve-url="ai-agent/approve?invocation=1"',
    '       data-deny-url="ai-agent/deny?invocation=1">',
    '    <div class="ai-conv-meta">',
    '      <span class="ai-agent-completed-badge"></span>',
    '      <span class="ai-meta-badge ai-agent-live-badge"><strong>Live:</strong> yes</span>',
    '      <span class="ai-agent-exit-badge"></span>',
    '    </div>',
    '    <div class="ai-agent-live-banner">',
    '      <div class="ai-live"><span class="spinner"></span><span class="ai-agent-live-text">Build is running - conversation streams automatically.</span></div>',
    '    </div>',
    '    <div class="ai-agent-approvals-container"></div>',
    '    <div class="ai-conv-stream ai-agent-events-container"></div>',
    '    <div class="ai-agent-empty ai-conv-empty">Waiting for conversation events...</div>',
    '    <div class="ai-agent-stats-container"></div>',
    '  </div>',
    '</div>'
  ].join('');
  return card;
}

test('initLiveView updates live, completed, and exit badges when build completes', async function () {
  assert.equal(typeof initLiveView, 'function');
  const card = createLiveCardDom();
  const root = card.querySelector('[data-ai-agent-root="true"]');
  const originalFetch = global.fetch;
  const originalSetTimeout = window.setTimeout;
  const scheduled = [];
  let callIndex = 0;

  window.setTimeout = function (fn, delay) {
    scheduled.push({ fn: fn, delay: delay });
    return scheduled.length;
  };
  global.fetch = async function () {
    callIndex += 1;
    if (callIndex === 1) {
      return {
        ok: true,
        status: 200,
        json: async function () {
          return {
            events: [{ category: 'assistant', label: 'Assistant', content: 'Working', delta: false }],
            nextStart: 1,
            live: true,
            exitCode: null,
            pendingApprovals: []
          };
        }
      };
    }
    return {
      ok: true,
      status: 200,
      json: async function () {
        return {
          events: [{ category: 'assistant', label: 'Assistant', content: ' done', delta: true }],
          nextStart: 2,
          live: false,
          exitCode: 0,
          completedAt: 'Mon Dec 21 19:50:00 UTC 2026',
          pendingApprovals: [],
          usageStats: {
            inputTokens: 1200,
            outputTokens: 350,
            costDisplay: '$0.05',
            durationDisplay: '2.4s'
          }
        };
      }
    };
  };

  try {
    await initLiveView(root);
    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0].delay, 2000);
    await scheduled[0].fn();

    assert.equal(scheduled.length, 1, 'Polling should stop after completion');
    assert.equal(root.querySelector('.ai-agent-live-banner').hidden, true);
    assert.equal(root.querySelector('.ai-agent-live-badge').textContent, 'Live: no');
    assert.match(
      root.querySelector('.ai-agent-completed-badge').textContent,
      /Completed:\s*Mon Dec 21 19:50:00 UTC 2026/
    );
    assert.equal(root.querySelector('.ai-agent-exit-badge').textContent, 'Exit: 0');
    assert.equal(card.querySelector('.ai-agent-summary-exit-badge').textContent, 'Exit: 0');
    assert.equal(root.querySelector('.ai-msg-content-assistant').textContent, 'Working done');
    assert.match(root.querySelector('.ai-agent-stats-container').textContent, /1,200 tokens/);
  } finally {
    global.fetch = originalFetch;
    window.setTimeout = originalSetTimeout;
  }
});

test('initLiveView stops immediately on permanent HTTP error status', async function () {
  assert.equal(typeof initLiveView, 'function');
  const card = createLiveCardDom();
  const root = card.querySelector('[data-ai-agent-root="true"]');
  const originalFetch = global.fetch;
  const originalSetTimeout = window.setTimeout;
  const scheduled = [];

  window.setTimeout = function (fn, delay) {
    scheduled.push({ fn: fn, delay: delay });
    return scheduled.length;
  };
  global.fetch = async function () {
    return { ok: false, status: 403, statusText: 'Forbidden' };
  };

  try {
    await initLiveView(root);
    assert.equal(scheduled.length, 0, 'Polling must stop immediately on 403');
    assert.equal(root.querySelector('.ai-agent-live-badge').textContent, 'Live: no');
    assert.equal(root.querySelector('.spinner').hidden, true);
    assert.match(root.querySelector('.ai-agent-live-banner').textContent, /Live updates paused/);
  } finally {
    global.fetch = originalFetch;
    window.setTimeout = originalSetTimeout;
  }
});

test('initLiveView backs off and stops after repeated transient failures', async function () {
  assert.equal(typeof initLiveView, 'function');
  const card = createLiveCardDom();
  const root = card.querySelector('[data-ai-agent-root="true"]');
  const originalFetch = global.fetch;
  const originalSetTimeout = window.setTimeout;
  const scheduled = [];

  window.setTimeout = function (fn, delay) {
    scheduled.push({ fn: fn, delay: delay });
    return scheduled.length;
  };
  global.fetch = async function () {
    throw new Error('network down');
  };

  try {
    await initLiveView(root);
    while (scheduled.length > 0) {
      const next = scheduled.shift();
      await next.fn();
    }
    assert.equal(root.querySelector('.ai-agent-live-badge').textContent, 'Live: no');
    assert.equal(root.querySelector('.spinner').hidden, true);
    assert.match(root.querySelector('.ai-agent-live-banner').textContent, /Live updates paused/);
  } finally {
    global.fetch = originalFetch;
    window.setTimeout = originalSetTimeout;
  }
});
