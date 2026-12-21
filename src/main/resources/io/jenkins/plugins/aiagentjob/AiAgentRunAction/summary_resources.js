(function () {
  function buildApprovalUrl(url, id, reason) {
    const params = new URLSearchParams();
    params.append('id', id);
    if (reason != null && reason !== '') {
      params.append('reason', reason);
    }
    return url + (url.indexOf('?') >= 0 ? '&' : '?') + params.toString();
  }

  function isSafeUrl(value, allowMailto, baseUrl) {
    if (!value) {
      return false;
    }
    try {
      const base = baseUrl
        || (typeof window !== 'undefined' ? window.location.href : 'https://localhost/');
      const parsed = new URL(value, base);
      return parsed.protocol === 'http:'
        || parsed.protocol === 'https:'
        || (allowMailto && parsed.protocol === 'mailto:');
    } catch (e) {
      return false;
    }
  }

  function esc(text) {
    const div = document.createElement('div');
    div.appendChild(document.createTextNode(text || ''));
    return div.innerHTML;
  }

  function escAttr(text) {
    return esc(text).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function inlineMd(text) {
    let html = esc(text);
    html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    html = html.replace(/_([^_]+)_/g, '<em>$1</em>');
    return html;
  }

  function mdToHtmlFallback(text) {
    if (!text) {
      return '';
    }
    const lines = text.split('\n');
    let out = '';
    let inCode = false;
    let inList = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.indexOf('```') === 0) {
        if (inList) {
          out += '</ul>';
          inList = false;
        }
        if (inCode) {
          out += '</code></pre>';
          inCode = false;
        } else {
          out += '<pre><code>';
          inCode = true;
        }
        continue;
      }
      if (inCode) {
        out += esc(line) + '\n';
        continue;
      }
      const trimmed = line.trim();
      if (trimmed.indexOf('- ') === 0 || trimmed.indexOf('* ') === 0) {
        if (!inList) {
          out += '<ul>';
          inList = true;
        }
        out += '<li>' + inlineMd(trimmed.substring(2)) + '</li>';
        continue;
      }
      if (inList) {
        out += '</ul>';
        inList = false;
      }
      if (trimmed.indexOf('### ') === 0) {
        out += '<strong>' + inlineMd(trimmed.substring(4)) + '</strong><br/>';
      } else if (trimmed.indexOf('## ') === 0) {
        out += '<strong>' + inlineMd(trimmed.substring(3)) + '</strong><br/>';
      } else if (trimmed.indexOf('# ') === 0) {
        out += '<strong>' + inlineMd(trimmed.substring(2)) + '</strong><br/>';
      } else if (trimmed === '---') {
        out += '<hr/>';
      } else if (trimmed === '') {
        out += '<br/>';
      } else {
        out += inlineMd(line) + '<br/>';
      }
    }

    if (inCode) {
      out += '</code></pre>';
    }
    if (inList) {
      out += '</ul>';
    }
    while (out.length >= 5 && out.substring(out.length - 5) === '<br/>') {
      out = out.substring(0, out.length - 5);
    }
    return out;
  }

  function sanitizeHtml(html) {
    const allowedAttributes = {
      A: ['href', 'title'],
      CODE: ['class'],
      IMG: ['src', 'alt', 'title'],
      OL: ['start'],
      TD: ['align', 'colspan', 'rowspan'],
      TH: ['align', 'colspan', 'rowspan']
    };
    const allowedTags = new Set([
      'A', 'BLOCKQUOTE', 'BR', 'CODE', 'DEL', 'EM', 'H1', 'H2', 'H3', 'H4',
      'H5', 'H6', 'HR', 'IMG', 'LI', 'OL', 'P', 'PRE', 'STRONG', 'TABLE',
      'TBODY', 'TD', 'TH', 'THEAD', 'TR', 'UL'
    ]);
    const template = document.createElement('template');
    template.innerHTML = html;
    const elements = template.content.querySelectorAll('*');
    for (let i = 0; i < elements.length; i++) {
      const element = elements[i];
      if (!allowedTags.has(element.tagName)) {
        if (element.parentNode) {
          element.parentNode.replaceChild(
            document.createTextNode(element.textContent || ''),
            element
          );
        }
        continue;
      }

      const allowed = allowedAttributes[element.tagName] || [];
      const attributes = Array.prototype.slice.call(element.attributes);
      for (let j = 0; j < attributes.length; j++) {
        if (allowed.indexOf(attributes[j].name.toLowerCase()) === -1) {
          element.removeAttribute(attributes[j].name);
        }
      }

      if (element.tagName === 'A' && element.hasAttribute('href')) {
        if (!isSafeUrl(element.getAttribute('href'), true)) {
          element.removeAttribute('href');
        }
      } else if (element.tagName === 'IMG' && element.hasAttribute('src')) {
        if (!isSafeUrl(element.getAttribute('src'), false)) {
          element.removeAttribute('src');
        }
      }
    }
    const output = document.createElement('div');
    output.appendChild(template.content.cloneNode(true));
    return output.innerHTML;
  }

  function mdToHtml(text) {
    let html;
    if (window.marked && typeof window.marked.parse === 'function') {
      html = window.marked.parse(esc(text || ''), {
        async: false,
        breaks: true,
        gfm: true,
        headerIds: false,
        mangle: false
      });
    } else {
      html = mdToHtmlFallback(text);
    }
    return sanitizeHtml(html);
  }

  function renderMarkdownNodes(root) {
    const elems = root.querySelectorAll('.ai-md-src');
    for (let i = 0; i < elems.length; i++) {
      elems[i].innerHTML = mdToHtml(elems[i].getAttribute('data-md') || '');
    }
  }

  function excerpt(text, len) {
    if (!text) {
      return '';
    }
    if (text.length <= len) {
      return esc(text);
    }
    return esc(text.substring(0, len)) + '...';
  }

  function renderEvent(ev) {
    const cat = ev.category;
    let html = '<div class="ai-ev" data-category="' + escAttr(cat) + '">';

    if (cat === 'assistant' || cat === 'user' || cat === 'result' || cat === 'error') {
      html += '<span class="ai-badge ai-badge-' + escAttr(cat) + '">' + esc(ev.label) + '</span>';
      const contentClasses = 'ai-msg-content' + (cat === 'assistant' ? ' ai-msg-content-assistant' : '');
      html += '<div class="' + contentClasses + '" data-md="' + escAttr(ev.content || '') + '">' + mdToHtml(ev.content) + '</div>';
    } else if (cat === 'tool_call') {
      html += '<details>';
      html += '<summary class="ai-tool-header ai-details-summary">';
      html += '<span class="ai-badge ai-badge-tool_call">TOOL</span>';
      html += '<span class="ai-tool-label">' + esc(ev.label) + '</span>';
      if (ev.toolInput) {
        html += '<span class="ai-tool-input-preview">' + excerpt(ev.toolInput, 120) + '</span>';
      }
      html += '</summary>';
      html += '<div class="ai-tool-body">';
      if (ev.toolInput) {
        html += '<div class="ai-tool-section-label">Input</div>';
        html += '<div class="ai-tool-section-content">' + esc(ev.toolInput) + '</div>';
      }
      html += '</div></details>';
    } else if (cat === 'tool_result') {
      html += '<details>';
      html += '<summary class="ai-tool-header ai-details-summary">';
      html += '<span class="ai-badge ai-badge-tool_result">OUTPUT</span>';
      html += '<span class="ai-tool-label">' + esc(ev.label) + '</span>';
      if (ev.toolInput) {
        html += '<span class="ai-tool-input-preview">' + excerpt(ev.toolInput, 120) + '</span>';
      } else if (ev.toolOutput) {
        html += '<span class="ai-tool-input-preview ai-tool-output-preview">' + excerpt(ev.toolOutput, 80) + '</span>';
      }
      html += '</summary>';
      html += '<div class="ai-tool-body">';
      if (ev.toolInput) {
        html += '<div class="ai-tool-section-label">Input</div>';
        html += '<div class="ai-tool-section-content">' + esc(ev.toolInput) + '</div>';
      }
      if (ev.toolOutput) {
        html += '<div class="ai-tool-section-label">Output</div>';
        html += '<div class="ai-tool-section-content">' + esc(ev.toolOutput) + '</div>';
      }
      html += '</div></details>';
    } else if (cat === 'thinking') {
      html += '<details>';
      html += '<summary class="ai-details-summary">';
      html += '<span class="ai-badge ai-badge-thinking">Thinking</span>';
      html += '</summary>';
      html += '<div class="ai-thinking-text" data-content="' + escAttr(ev.content || '') + '">' + esc(ev.content) + '</div>';
      html += '</details>';
    } else {
      html += '<details>';
      html += '<summary class="ai-details-summary">';
      html += '<span class="ai-badge ai-badge-' + escAttr(cat) + '">' + esc(ev.label) + '</span>';
      html += '<span class="ai-system-text">' + excerpt(ev.content, 100) + '</span>';
      html += '</summary>';
      html += '<div class="ai-system-text ai-system-detail">' + esc(ev.content) + '</div>';
      html += '</details>';
    }

    html += '</div>';
    return html;
  }

  function appendDelta(container, ev) {
    if (!ev || !ev.delta || (ev.category !== 'assistant' && ev.category !== 'thinking')) {
      return false;
    }
    const previousEvent = container.lastElementChild;
    if (!previousEvent || previousEvent.getAttribute('data-category') !== ev.category) {
      return false;
    }
    const selector = ev.category === 'assistant'
      ? '.ai-msg-content-assistant'
      : '.ai-thinking-text';
    const last = previousEvent.querySelector(selector);
    if (!last) {
      return false;
    }
    if (ev.category === 'assistant') {
      const previousMd = last.getAttribute('data-md') || '';
      const mergedMd = previousMd + (ev.content || '');
      last.setAttribute('data-md', mergedMd);
      last.innerHTML = mdToHtml(mergedMd);
    } else {
      const mergedText = (last.getAttribute('data-content') || '') + (ev.content || '');
      last.setAttribute('data-content', mergedText);
      last.textContent = mergedText;
    }
    return true;
  }

  function renderApprovals(container, approveUrl, denyUrl, approvals, crumbRequestField, crumbValue) {
    if (!container) {
      return;
    }
    if (!approvals || approvals.length === 0) {
      container.innerHTML = '';
      return;
    }
    let html = '';
    for (let i = 0; i < approvals.length; i++) {
      const approval = approvals[i];
      html += '<div class="ai-approval-card" data-approval-id="' + escAttr(approval.id) + '">';
      html += '<strong>Approval required:</strong> ' + esc(approval.toolName);
      html += ' <span class="ai-approval-summary">- ' + esc(approval.inputSummary) + '</span>';
      html += '<div class="actions">';
      html += '<button type="button" class="jenkins-button jenkins-button--primary ai-approve-btn" '
            + 'data-url="' + escAttr(approveUrl) + '" data-id="' + escAttr(approval.id) + '">Approve</button>';
      html += '<input type="text" placeholder="reason (optional)" class="ai-approval-reason ai-deny-reason-input jenkins-input" />';
      html += '<button type="button" class="jenkins-button jenkins-button--primary ai-deny-btn" '
            + 'data-url="' + escAttr(denyUrl) + '" data-id="' + escAttr(approval.id) + '">Deny</button>';
      html += '</div></div>';
    }
    container.innerHTML = html;

    container.querySelectorAll('.ai-approve-btn').forEach(function(btn) {
      btn.addEventListener('click', function() {
        sendApprovalAction(btn.dataset.url, btn.dataset.id, null, crumbRequestField, crumbValue, btn.closest('.ai-approval-card'));
      });
    });
    container.querySelectorAll('.ai-deny-btn').forEach(function(btn) {
      btn.addEventListener('click', function() {
        const card = btn.closest('.ai-approval-card');
        const reasonInput = card.querySelector('.ai-deny-reason-input');
        const reason = reasonInput ? reasonInput.value : '';
        sendApprovalAction(btn.dataset.url, btn.dataset.id, reason, crumbRequestField, crumbValue, card);
      });
    });
  }

  function sendApprovalAction(url, id, reason, crumbRequestField, crumbValue, card) {
    const buttons = card.querySelectorAll('button');
    buttons.forEach(function(b) { b.disabled = true; });

    const headers = { 'Accept': 'application/json' };
    if (crumbRequestField && crumbValue) {
      headers[crumbRequestField] = crumbValue;
    }

    fetch(buildApprovalUrl(url, id, reason), {
      method: 'POST',
      credentials: 'same-origin',
      headers: headers
    }).then(function(response) {
      if (response.ok) {
        const isDeny = reason != null;
        card.innerHTML = '<div class="ai-approval-decided ' + (isDeny ? 'ai-approval-denied' : 'ai-approval-approved') + '">'
          + (isDeny ? '✗ Denied' : '✓ Approved') + '</div>';
      } else {
        buttons.forEach(function(b) { b.disabled = false; });
        response.text().then(function(text) {
          let errEl = card.querySelector('.ai-approval-error');
          if (!errEl) {
            errEl = document.createElement('div');
            errEl.className = 'ai-approval-error';
            card.appendChild(errEl);
          }
          errEl.textContent = 'Error: ' + (text || response.statusText);
        });
      }
    }).catch(function() {
      buttons.forEach(function(b) { b.disabled = false; });
    });
  }

  function renderStats(container, stats) {
    if (!container || !stats) {
      return;
    }
    let html = '<div class="ai-stats">';
    if (stats.costDisplay) {
      html += '<div class="ai-stats-item"><span class="ai-stats-label">Cost:</span><span class="ai-stats-value ai-stats-cost">' + esc(stats.costDisplay) + '</span></div>';
    }
    if (stats.durationDisplay) {
      html += '<div class="ai-stats-item"><span class="ai-stats-label">Duration:</span><span class="ai-stats-value ai-stats-duration">' + esc(stats.durationDisplay) + '</span></div>';
    }
    if (stats.inputTokens > 0) {
      html += '<div class="ai-stats-item"><span class="ai-stats-label">Input:</span><span class="ai-stats-value">' + stats.inputTokens.toLocaleString() + ' tokens</span></div>';
    }
    if (stats.outputTokens > 0) {
      html += '<div class="ai-stats-item"><span class="ai-stats-label">Output:</span><span class="ai-stats-value">' + stats.outputTokens.toLocaleString() + ' tokens</span></div>';
    }
    if (stats.cacheReadTokens > 0) {
      html += '<div class="ai-stats-item"><span class="ai-stats-label">Cache Read:</span><span class="ai-stats-value">' + stats.cacheReadTokens.toLocaleString() + ' tokens</span></div>';
    }
    if (stats.cacheWriteTokens > 0) {
      html += '<div class="ai-stats-item"><span class="ai-stats-label">Cache Write:</span><span class="ai-stats-value">' + stats.cacheWriteTokens.toLocaleString() + ' tokens</span></div>';
    }
    if (stats.reasoningTokens > 0) {
      html += '<div class="ai-stats-item"><span class="ai-stats-label">Reasoning:</span><span class="ai-stats-value">' + stats.reasoningTokens.toLocaleString() + ' tokens</span></div>';
    }
    if (stats.numTurns > 0) {
      html += '<div class="ai-stats-item"><span class="ai-stats-label">Turns:</span><span class="ai-stats-value">' + stats.numTurns + '</span></div>';
    }
    if (stats.toolCalls > 0) {
      html += '<div class="ai-stats-item"><span class="ai-stats-label">Tool Calls:</span><span class="ai-stats-value">' + stats.toolCalls + '</span></div>';
    }
    html += '</div>';
    container.innerHTML = html;
  }

  function updateExitBadge(container, exitCode) {
    if (!container) {
      return;
    }
    container.innerHTML = '';
    if (exitCode === null || exitCode === undefined) {
      return;
    }
    const badge = document.createElement('span');
    badge.className = 'ai-meta-badge ' + (exitCode === 0 ? 'ai-meta-badge-exit-success' : 'ai-meta-badge-exit-failure');
    badge.textContent = 'Exit: ' + exitCode;
    container.appendChild(badge);
  }

  function updateLiveBadge(badge, live) {
    if (!badge) {
      return;
    }
    badge.innerHTML = '';
    const strong = document.createElement('strong');
    strong.textContent = 'Live:';
    badge.appendChild(strong);
    badge.appendChild(document.createTextNode(live ? ' yes' : ' no'));
  }

  function updateCompletedBadge(container, completedAt) {
    if (!container) {
      return;
    }
    container.innerHTML = '';
    if (!completedAt) {
      return;
    }
    const badge = document.createElement('span');
    badge.className = 'ai-meta-badge';
    const strong = document.createElement('strong');
    strong.textContent = 'Completed:';
    badge.appendChild(strong);
    badge.appendChild(document.createTextNode(' ' + completedAt));
    container.appendChild(badge);
  }

  function withStart(url, start) {
    return url + (url.indexOf('?') >= 0 ? '&' : '?') + 'start=' + start;
  }

  function isNonRetryableStatus(status) {
    return status === 401 || status === 403 || status === 404;
  }

  function initLiveView(root) {
    const progressiveEventsUrl = root.dataset.progressiveEventsUrl;
    const approveUrl = root.dataset.approveUrl;
    const denyUrl = root.dataset.denyUrl;
    const container = root.querySelector('.ai-agent-events-container');
    const emptyMsg = root.querySelector('.ai-agent-empty');
    const liveBanner = root.querySelector('.ai-agent-live-banner');
    const approvalsContainer = root.querySelector('.ai-agent-approvals-container');
    const exitBadge = root.querySelector('.ai-agent-exit-badge');
    const liveBadge = root.querySelector('.ai-agent-live-badge');
    const completedBadge = root.querySelector('.ai-agent-completed-badge');
    const card = typeof root.closest === 'function' ? root.closest('.ai-invocation-card') : null;
    const summaryExitBadge = card ? card.querySelector('.ai-agent-summary-exit-badge') : null;
    const statsContainer = root.querySelector('.ai-agent-stats-container');
    let nextStart = 0;
    let isLive = true;
    let eventCount = 0;
    let consecutiveFailures = 0;
    let crumbRequestField = '';
    let crumbValue = '';
    const basePollInterval = 2000;
    const maxPollInterval = 30000;
    const maxConsecutiveFailures = 5;

    function pauseLiveUpdates() {
      isLive = false;
      updateLiveBadge(liveBadge, false);
      if (liveBanner) {
        const spinner = liveBanner.querySelector('.spinner');
        if (spinner) {
          spinner.hidden = true;
        }
        const liveText = liveBanner.querySelector('.ai-agent-live-text');
        const message = 'Live updates paused after connection errors. Refresh the page to retry.';
        if (liveText) {
          liveText.textContent = message;
        } else {
          liveBanner.textContent = message;
        }
      }
    }

    function schedulePoll() {
      if (isLive) {
        const delay = Math.min(maxPollInterval, basePollInterval * Math.pow(2, consecutiveFailures));
        window.setTimeout(poll, delay);
      }
    }

    async function poll() {
      try {
        const response = await fetch(withStart(progressiveEventsUrl, nextStart), {
          credentials: 'same-origin',
          headers: { Accept: 'application/json' }
        });
        if (!response.ok) {
          if (isNonRetryableStatus(response.status)) {
            pauseLiveUpdates();
          } else {
            consecutiveFailures++;
            if (consecutiveFailures >= maxConsecutiveFailures) {
              pauseLiveUpdates();
            }
          }
          return;
        }
        consecutiveFailures = 0;
        const data = await response.json();
        const events = data.events || [];
        const shouldScroll =
          container.scrollHeight - container.scrollTop - container.clientHeight < 50;
        if (events.length > 0) {
          let html = '';
          for (let i = 0; i < events.length; i++) {
            if (events[i].delta && html) {
              container.insertAdjacentHTML('beforeend', html);
              html = '';
            }
            if (appendDelta(container, events[i])) {
              continue;
            }
            html += renderEvent(events[i]);
            eventCount++;
          }
          if (html) {
            container.insertAdjacentHTML('beforeend', html);
          }
          if (shouldScroll) {
            container.scrollTop = container.scrollHeight;
          }
        }
        nextStart = typeof data.nextStart === 'number' ? data.nextStart : nextStart;
        isLive = Boolean(data.live);
        if (data.crumbRequestField && data.crumb) {
          crumbRequestField = data.crumbRequestField;
          crumbValue = data.crumb;
        }
        if (emptyMsg) {
          emptyMsg.hidden = eventCount > 0;
          if (!isLive && eventCount === 0) {
            emptyMsg.textContent = 'No conversation events captured.';
          }
        }
        if (liveBanner) {
          liveBanner.hidden = !isLive;
        }
        updateLiveBadge(liveBadge, isLive);
        if (!isLive && data.completedAt) {
          updateCompletedBadge(completedBadge, data.completedAt);
        }
        renderApprovals(
          approvalsContainer,
          approveUrl,
          denyUrl,
          data.pendingApprovals,
          crumbRequestField,
          crumbValue
        );
        updateExitBadge(exitBadge, data.exitCode);
        updateExitBadge(summaryExitBadge, data.exitCode);
        if (data.usageStats) {
          renderStats(statsContainer, data.usageStats);
        }
      } catch (ignored) {
        consecutiveFailures++;
        if (consecutiveFailures >= maxConsecutiveFailures) {
          pauseLiveUpdates();
        }
      } finally {
        schedulePoll();
      }
    }

    return poll();
  }

  function init() {
    const roots = document.querySelectorAll('[data-ai-agent-root="true"]');
    for (let i = 0; i < roots.length; i++) {
      renderMarkdownNodes(roots[i]);
      if (roots[i].dataset.live === 'true') {
        initLiveView(roots[i]);
      }
    }

    const details = document.querySelectorAll('.ai-invocation-details');
    if (details.length > 0) {
      const conv = details[0].querySelector('.ai-conv');
      if (conv) {
        conv.classList.remove('jenkins-hidden');
      }
      for (let j = 0; j < details.length; j++) {
        const title = details[j].querySelector('.ai-invocation-title');
        const conversation = details[j].querySelector('.ai-conv');
        title.addEventListener('click', function () {
          conversation.classList.toggle('jenkins-hidden');
        });
      }
    }
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = {
      appendDelta: appendDelta,
      buildApprovalUrl: buildApprovalUrl,
      initLiveView: initLiveView,
      isSafeUrl: isSafeUrl,
      renderEvent: renderEvent,
      sanitizeHtml: sanitizeHtml
    };
    return;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
