// The loading shell's SSE client. Streams progress logs from /api/status, then
// swaps the whole document for the rendered dashboard on the `done` event.
//
// Reads #logs at top level, so the tag that loads this file must stay AFTER
// <div id="logs"> in public/index.html.
{
    const logsEl = document.getElementById('logs');
    const search = new URLSearchParams(window.location.search);
    const logsOnly = search.has('logs');
    // Forward the TWIN_SERVERS test hook too: the page URL is what an A/B test
    // controls (startingPath), but the render happens on /api/status, so the
    // param has to travel with the stream request.
    // One id for this page load. The shell mints it because it makes the
    // /api/status request; the server stores that page's rows under it and
    // echoes it back in __DASH, so every later call (ai-stream, repo-scan,
    // repo-sync) resolves against THIS page's data and not another tab's.
    const PAGE_SID = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const sseParams = ['sid=' + PAGE_SID];
    if (logsOnly) sseParams.push('logs');
    // Forward every test_* param rather than naming them one at a time: the page
    // URL is what a test controls, but the render happens on /api/status.
    for (const [key, value] of search) {
        if (key.startsWith('test_')) sseParams.push(key + '=' + encodeURIComponent(value));
    }
    const sseUrl = sseParams.length ? '/api/status?' + sseParams.join('&') : '/api/status';
    const eventSource = new EventSource(sseUrl);

    const addLog = (msg, type, t) => {
        const line = document.createElement('div');
        line.className = 'log-line log-' + type;
        line.textContent = '[' + t + 's] ' + msg;
        logsEl.appendChild(line);
        window.scrollTo(0, document.body.scrollHeight);
        console.log('[' + t + 's] ' + msg);
    };

    const onSSE = (source, eventName, handler) => {
        source.addEventListener(eventName, event => {
            const data = JSON.parse(event.data);
            if (data.error) { console.error(data.error); return; }
            handler(data);
        });
    };

    onSSE(eventSource, 'log', data => addLog(data.message, data.type, data.t || '0.0'));
    onSSE(eventSource, 'syscall', data => {
        const line = document.createElement('div');
        line.className = 'log-line';
        const statusColor = data.ok ? '#3fb950' : '#f85149';
        const prefix = '[' + data.t + 's] ';
        line.innerHTML = '<span style="color:#484f58">' + prefix + '</span>'
            + '<span style="color:' + statusColor + '">[' + (data.ok ? 'OK' : 'FAIL') + ' ' + data.dur + ']</span>'
            + (data.pwd ? ' <span style="color:#484f58">pwd=' + data.pwd + '</span>' : '')
            + ' <span style="color:#c9d1d9">' + data.cmd.replace(/&/g,'&amp;').replace(/</g,'&lt;') + '</span>'
            + (data.reason ? ' <span style="color:#6e7681">(' + data.reason.replace(/&/g,'&amp;').replace(/</g,'&lt;') + ')</span>' : '');
        logsEl.appendChild(line);
        window.scrollTo(0, document.body.scrollHeight);
        console.log(prefix + '[' + (data.ok ? 'OK' : 'FAIL') + ' ' + data.dur + ']' + (data.pwd ? ' pwd=' + data.pwd : '') + ' ' + data.cmd + (data.reason ? ' (' + data.reason + ')' : ''));
    });
    onSSE(eventSource, 'done', data => {
        eventSource.close();
        console.log('RENDERING MAIN HTML');
        document.open();
        document.write(data.html);
        document.close();
        window.scrollTo(0, 0);
    });
    onSSE(eventSource, 'logs-done', () => {
        eventSource.close();
        addLog('--- logs-only mode: page render skipped ---', 'success');
    });
    onSSE(eventSource, 'fatal', () => {});

    eventSource.onerror = () => {
        if (eventSource.readyState === EventSource.CLOSED) return;
        eventSource.close();
        console.error('Status stream connection lost');
    };

    addLog('Connecting...', 'info');
}
