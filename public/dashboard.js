        let _activeTab = localStorage.getItem('activeTab') || 'prs';

        function switchTab(tab) {
            sessionStorage.setItem('scrollY-' + _activeTab, window.scrollY);
            _activeTab = tab;
            localStorage.setItem('activeTab', tab);
            document.querySelectorAll('.tab-panel').forEach(panel => panel.classList.remove('active'));
            document.querySelectorAll('.nav-tab').forEach(tab => tab.classList.remove('active'));
            document.getElementById('tab-' + tab).classList.add('active');
            document.querySelector('.nav-tab[data-tab="'+tab+'"]').classList.add('active');
            window.scrollTo(0, parseInt(sessionStorage.getItem('scrollY-' + tab)) || 0);
        }

        const saveFoldState = () => {
            document.querySelectorAll('.tab-panel').forEach(panel => {
                const tab = panel.id.replace('tab-', '');
                const state = [];
                panel.querySelectorAll('h2').forEach(heading => state.push(heading.classList.contains('folded')));
                localStorage.setItem('foldState-' + tab, JSON.stringify(state));
            });
        };
        const restoreFoldState = () => {
            document.querySelectorAll('.tab-panel').forEach(panel => {
                const tab = panel.id.replace('tab-', '');
                const raw = localStorage.getItem('foldState-' + tab);
                if (!raw) return;
                const state = JSON.parse(raw);
                panel.querySelectorAll('h2').forEach((heading, idx) => {
                    if (state[idx]) heading.classList.add('folded');
                });
            });
        };
        function toggleFold(el) {
            el.classList.toggle('folded');
            saveFoldState();
        }
        function foldAll() {
            const panel = document.getElementById('tab-' + _activeTab);
            panel.querySelectorAll('h2').forEach(heading => heading.classList.add('folded'));
            saveFoldState();
        }
        function unfoldAll() {
            const panel = document.getElementById('tab-' + _activeTab);
            panel.querySelectorAll('h2').forEach(heading => heading.classList.remove('folded'));
            saveFoldState();
        }
        // Both used to be logic spelled out inside an onclick=/onchange=
        // attribute. istanbul cannot instrument an HTML attribute, so that code
        // could never appear in a coverage report — see coverage.js.
        function toggleUpdatePopup(show) {
            const display = show ? 'block' : 'none';
            document.getElementById('update-overlay').style.display = display;
            document.getElementById('update-popup').style.display = display;
        }
        function changePeriod(period) {
            // withTestParams, like every other call that touches server state:
            // without the run id the write lands in the real data/period.json
            // instead of the run's own directory. Defined below at the top level
            // of this classic script, so it is initialised long before an
            // onchange can fire.
            fetch(withTestParams('/api/period'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ period }),
            }).then(resp => resp.json()).then(data => {
                if (data.error) throw new Error(data.error);
                location.reload();
            });
        }

        restoreFoldState();
        switchTab(_activeTab);
        window.addEventListener('beforeunload', () => {
            sessionStorage.setItem('scrollY-' + _activeTab, window.scrollY);
        });

        const _clonePaths = {};
        const CHIP_PALETTE = window.__DASH.CHIP_PALETTE;
        const STATE_TONES = window.__DASH.STATE_TONES;
        const DIVERGE_LABELS = window.__DASH.DIVERGE_LABELS;
        function makeChip(label, tone, extraClass) {
            const p = CHIP_PALETTE[tone] || CHIP_PALETTE.grey;
            return '<span class="chip' + (extraClass ? ' ' + extraClass : '') + '" style="color:' + p.color + ';background:' + p.bg + ';border-color:' + p.border + '">' + label + '</span>';
        }
        function inlineChat(index) {
            fetch('/api/chat?sid=' + (window.__DASH?.SID ?? ''), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ index, action: 'chat-here', clonePath: _clonePaths[index] || '' })
            }).then(resp => resp.json()).then(data => {
                if (data.error) throw new Error(data.error);
                const actionsEl = document.getElementById('inline-actions-' + index);
                if (actionsEl) showCopyToast(actionsEl, 'opened terminal window');
            });
        }
        function inlineIDE(cmd, index) {
            fetch('/api/open-ide', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cmd, clonePath: _clonePaths[index] || '' })
            }).then(resp => resp.json()).then(data => {
                if (data.error) throw new Error(data.error);
            });
        }

        function toHomePath(path) {
            const parts = path.split('/');
            return (parts[1] === 'home' || parts[1] === 'Users') ? '~/' + parts.slice(3).join('/') : path;
        }
        function renderCloneChips(clone, opts) {
            let html = '';
            const count = clone.changedFiles ? clone.changedFiles.length : (clone.changedCount || 0);
            if (clone.dirty) {
                const label = opts && opts.dirtyLabel ? opts.dirtyLabel(count) : (count + ' changed');
                html += makeChip(label, 'yellow');
            } else {
                html += makeChip('clean', 'green');
            }
            const dl = DIVERGE_LABELS[clone.divergeStatus];
            if (dl) html += makeChip(dl[0], dl[1]);
            return html;
        }
        for (const c of window.__DASH.CHECKOUT_CLONE_DATA) {
            _clonePaths[c.idx] = c.path;
            const bc = document.getElementById('branch-' + c.idx);
            if (bc) bc.innerHTML += renderCloneChips(c);
        }

        function copyPrompt(index) {
            const log = document.getElementById('ai-log-' + index);
            const text = log.textContent || '';
            if (!text) return;
            const btn = log.parentNode.querySelector('.copy-prompt');
            navigator.clipboard.writeText(text).then(() => showCopyToast(btn));
        }

        function showCopyToast(el, msg) {
            const wrapper = el.closest('td') || el.parentNode;
            wrapper.style.position = 'relative';
            const toast = document.createElement('span');
            toast.className = 'copy-toast';
            toast.textContent = msg || 'copied!';
            wrapper.appendChild(toast);
            setTimeout(() => toast.remove(), 1500);
        }

        function copyBranch(el) {
            const text = el.textContent;
            if (!text) return;
            navigator.clipboard.writeText(text).then(() => showCopyToast(el));
        }

        function updateHeadingCount(row, delta) {
            let heading = row.closest('table').previousElementSibling;
            while (heading && heading.tagName !== 'H2') heading = heading.previousElementSibling;
            if (!heading) return;
            const match = heading.textContent.match(/\((\d+)\)/);
            if (match) {
                const newCount = Math.max(0, parseInt(match[1]) + delta);
                heading.childNodes.forEach(node => {
                    if (node.nodeType === 3) node.textContent = node.textContent.replace(/\(\d+\)/, '(' + newCount + ')');
                });
            }
        }

        function updateCorrespondenceTab() {
            const tab = document.querySelector('span.nav-tab[data-tab="correspondence"]');
            if (!tab) return;
            const count = Array.from(document.querySelectorAll('#tab-correspondence tr[data-idx]')).filter(row => row.style.display !== 'none').length;
            tab.textContent = tab.textContent.replace(/\((\d+)\)/, '(' + count + ')');
        }

        function updateInfoCount(prefix, delta) {
            const countEl = document.getElementById(prefix + '-count');
            const infoEl = document.getElementById(prefix + '-info');
            const newVal = Math.max(0, parseInt(countEl.textContent) + delta);
            countEl.textContent = newVal;
            infoEl.style.display = newVal > 0 ? '' : 'none';
            return newVal;
        }

        function closeManagedPopup() {
            document.getElementById('archive-overlay')?.remove();
            document.getElementById('archive-popup')?.remove();
        }

        // TWIN_SERVERS test isolation: an A/B test puts ?test_run_id=<8 hex> on the
        // page URL so its correspondence writes land in data/test-runs/<id>/ and a
        // retry (fresh id) starts clean. Every call that reads or writes that state
        // has to carry the id, or the write and the read land in different dirs.
        const TEST_PARAMS = [...new URLSearchParams(window.location.search)]
            .filter(([k]) => k.startsWith('test_'))
            .map(([k, v]) => k + '=' + encodeURIComponent(v))
            .join('&');
        const withTestParams = (url) => TEST_PARAMS
            ? url + (url.includes('?') ? '&' : '?') + TEST_PARAMS
            : url;

        function showManagedPopup(opts) {
            fetch(withTestParams(opts.apiUrl)).then(resp => resp.json()).then(data => {
                if (data.error) throw new Error(data.error);
                closeManagedPopup();

                const overlay = document.createElement('div');
                overlay.id = 'archive-overlay';
                const popup = document.createElement('div');
                popup.id = 'archive-popup';
                overlay.onclick = () => { overlay.remove(); popup.remove(); };

                const items = data[opts.dataKey];
                // Sort, don't render in insertion order. Insertion order is the order
                // this server's AI stream happened to judge each row, which differs
                // between the A/B twins (CONCURRENCY 8, independent data/ai-cache), so
                // an unsorted list makes two identical dashboards diff on pixels.
                // updatedAt is GitHub's own timestamp — same value on both sides.
                // Fall back to lastCommentAt for entries written before updatedAt was
                // stored, then to the URL: ties would otherwise keep insertion order,
                // because Array.sort is stable.
                const sortKey = url => items[url].updatedAt || items[url].lastCommentAt || '';
                const urls = Object.keys(items).sort(
                    (a, b) => sortKey(b).localeCompare(sortKey(a)) || a.localeCompare(b),
                );
                let html = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">'
                    + '<span style="color:#c9d1d9;font-size:14px;font-weight:600">' + opts.title + ' (' + urls.length + ')</span>'
                    + '<span style="cursor:pointer;color:#8b949e;font-size:18px" onclick="closeManagedPopup()">×</span>'
                    + '</div>';
                if (urls.length === 0) {
                    html += '<div style="color:#8b949e">No items.</div>';
                } else {
                    urls.forEach(url => {
                        const entry = items[url];
                        const title = (entry && entry.title) ? entry.title : (typeof entry === 'string' ? entry : url);
                        const escaped = url.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
                        html += '<div class="archive-item">'
                            + '<a href="' + escaped + '" target="_blank">' + title.replace(/&/g,'&amp;').replace(/</g,'&lt;') + '</a>'
                            + '<button class="unarchive-btn" onclick="' + opts.actionFn + '(\'' + escaped.replace(/'/g,'&#39;') + '\')">' + opts.buttonLabel + '</button>'
                            + '</div>';
                    });
                }
                popup.innerHTML = html;
                document.body.appendChild(overlay);
                document.body.appendChild(popup);
            });
        }

        function restoreItem(url, opts) {
            closeManagedPopup();

            fetch(withTestParams(opts.apiUrl), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(opts.postBody(url))
            }).then(resp => resp.json()).then(data => {
                if (data.error) throw new Error(data.error);
                const rows = document.querySelectorAll('#tab-correspondence tr[data-url="' + url.replace(/"/g, '\\"') + '"]');
                rows.forEach(row => {
                    opts.attrs.forEach(attr => row.removeAttribute(attr));
                    row.style.display = '';
                    updateHeadingCount(row, 1);
                    if (opts.onRow) opts.onRow(row);
                    const rowIdx = parseInt(row.getAttribute('data-idx'));
                    if (!isNaN(rowIdx) && !enqueued[rowIdx]) {
                        enqueued[rowIdx] = true;
                        pendingEnqueue.push(rowIdx);
                        if (!enqueueTimer) enqueueTimer = setTimeout(flushEnqueue, 50);
                    }
                });
                updateInfoCount(opts.infoPrefix, -1);
                updateCorrespondenceTab();
                if (data[opts.remainingKey] > 0) opts.reopenFn();
            });
        }

        function showArchived() {
            showManagedPopup({ apiUrl: '/api/correspondence-archive', dataKey: 'archived', title: 'Archived items', actionFn: 'unarchiveItem', buttonLabel: 'unarchive' });
        }
        function showUnimportant() {
            showManagedPopup({ apiUrl: '/api/correspondence-unimportant', dataKey: 'items', title: 'Unimportant items', actionFn: 'markImportant', buttonLabel: 'important' });
        }

        function unarchiveItem(url) {
            restoreItem(url, {
                apiUrl: '/api/correspondence-archive',
                postBody: itemUrl => ({ url: itemUrl, action: 'unarchive' }),
                attrs: ['data-archived'],
                infoPrefix: 'archive',
                remainingKey: 'archivedCount',
                reopenFn: showArchived,
            });
        }

        function markImportant(url) {
            restoreItem(url, {
                apiUrl: '/api/correspondence-unimportant',
                postBody: itemUrl => ({ url: itemUrl, action: 'mark-important' }),
                attrs: ['data-unimportant'],
                infoPrefix: 'unimportant',
                remainingKey: 'unimportantCount',
                reopenFn: showUnimportant,
                onRow: row => {
                    row.setAttribute('data-marked-important', '1');
                    const titleCol = row.querySelector('.title-col');
                    if (titleCol && !titleCol.querySelector('.important-badge')) {
                        titleCol.insertAdjacentHTML('beforeend', makeChip('marked as important', 'blue', 'important-badge'));
                    }
                },
            });
        }

        function archiveItem(url, el) {
            const row = el.closest('tr');
            const link = row.querySelector('.title-col a');
            const title = link ? link.textContent : url;
            const lastCommentAt = row.getAttribute('data-last-comment') || null;
            row.querySelector('.unarchived-badge')?.remove();
            row.setAttribute('data-archived', '1');
            row.style.display = 'none';
            updateHeadingCount(row, -1);
            updateCorrespondenceTab();
            updateInfoCount('archive', 1);
            fetch(withTestParams('/api/correspondence-archive'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url, action: 'archive', title, lastCommentAt })
            }).then(resp => resp.json()).then(data => {
                if (data.error) throw new Error(data.error);
            });
        }



        // Connect to AI status stream
        // This page's own AI-stream id. The server keys its enqueue callback on
        // it, so two pages against one server no longer clobber each other —
        // see the aiStreams map in server.js. Generated here rather than handed
        // out by the server so the first enqueue needs no round-trip.
        // Reuse the id the shell minted and the server stored this page's rows
        // under (echoed back in __DASH). Minting a fresh one here would point the
        // AI stream at a different key than /api/repo-scan uses.
        const AI_STREAM_ID = window.__DASH.SID
            || (Math.random().toString(36).slice(2) + Date.now().toString(36));
        const eventSource = new EventSource(withTestParams('/api/ai-stream?sid=' + AI_STREAM_ID));
        const phaseTimers = {};

        const onSSE = (source, eventName, handler) => {
            source.addEventListener(eventName, event => {
                const data = JSON.parse(event.data);
                if (data.error) { console.error(data.error); return; }
                handler(data);
            });
        };

        onSSE(eventSource, 'syscall', data => {
            console.log('[' + (data.ok ? 'OK' : 'FAIL') + ' ' + data.dur + ']' + (data.pwd ? ' pwd=' + data.pwd : '') + ' ' + data.cmd + (data.reason ? ' (' + data.reason + ')' : ''));
        });

        const pendingScanQueue = [];
        let scanRunning = false;
        // The background scan appends a clone badge, chips and the chat/IDE buttons
        // to rows seconds after the page already looks finished. Without an
        // indicator that is just buttons appearing on their own; with one, the page
        // says it is still working — and a test can wait for it to clear instead of
        // guessing a timeout.
        function setScanStatus() {
            const el = document.getElementById('scan-status');
            if (el) el.style.display = (scanRunning || pendingScanQueue.length) ? '' : 'none';
        }
        function drainScanQueue() {
            if (scanRunning || !pendingScanQueue.length) { setScanStatus(); return; }
            scanRunning = true;
            setScanStatus();
            const scanIdx = pendingScanQueue.shift();
            fetch(withTestParams('/api/repo-scan?sid=' + AI_STREAM_ID), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ index: scanIdx })
            }).then(resp => resp.json()).then(scan => {
                if (scan.error) throw new Error(scan.error);
                if (_clonePaths[scanIdx]) return; // checkout item — already has clone info
                const match = (scan.clones || []).find(clone => clone.onPRBranch && clone.divergeStatus !== 'behind' && clone.divergeStatus !== 'diverged');
                if (!match) return;
                _clonePaths[scanIdx] = match.path;
                // Append clone path to title cell
                const titleCell = document.getElementById('title-' + scanIdx);
                if (titleCell) {
                    titleCell.innerHTML += '<br><span class="clone-badge">' + toHomePath(match.path) + '</span>';
                }
                // Append dirty/diverge chips to branch cell
                const branchCell = document.getElementById('branch-' + scanIdx);
                if (branchCell) {
                    branchCell.innerHTML += renderCloneChips(match);
                }
                // Add chat/IDE buttons to inline actions
                const inlineEl = document.getElementById('inline-actions-' + scanIdx);
                if (!inlineEl) return;
                let html = '<span class="inline-action" onclick="inlineChat(' + scanIdx + ')">chat</span>';
                const ides = window.__DASH.INSTALLED_IDES;
                for (const ide of ides) {
                    const cmd = ide.cmd.replaceAll('&','&amp;').replaceAll('"','&quot;');
                    html += '<span class="inline-action" onclick="inlineIDE(&quot;' + cmd + '&quot;,' + scanIdx + ')">' + ide.name.replaceAll('&','&amp;').replaceAll('<','&lt;') + '</span>';
                }
                inlineEl.innerHTML = html;
            }).finally(() => {
                scanRunning = false;
                drainScanQueue();
                setScanStatus();
            });
        }

        onSSE(eventSource, 'ai-phase', data => {
            const cell = document.getElementById('status-' + data.index);
            if (!cell) return;
            const statusSpan = cell.querySelector('.status-text');
            if (!statusSpan) return;
            const branchCell = document.getElementById('branch-' + data.index);
            const startTime = Date.now();
            if (phaseTimers[data.index]) clearInterval(phaseTimers[data.index]);
            const update = () => {
                const elapsed = Math.floor((Date.now() - startTime) / 1000);
                statusSpan.textContent = 'Running "' + data.phase + '" for ' + elapsed + 's';
                if (branchCell && branchCell.classList.contains('status-loading')) {
                    branchCell.textContent = 'Running "' + data.phase + '" for ' + elapsed + 's';
                }
            };
            update();
            phaseTimers[data.index] = setInterval(update, 1000);
        });

        // An item that failed still has to RELEASE its row: stop the ai-phase
        // timer and drop every .loading / .status-loading marker on it. Only
        // 'ai-done' and 'pr-details' did that, and BOTH are wired through onSSE,
        // which short-circuits on a payload carrying `error` — which the failure
        // path always sets. So a failed row kept rewriting 'Running "…" for Ns'
        // forever (a number that differs between the two A/B sides) and kept the
        // markers the visreg suite's settleAi waits on until it times out.
        function releaseRow(index, text) {
            if (phaseTimers[index]) { clearInterval(phaseTimers[index]); delete phaseTimers[index]; }
            // Branch/CI cells exist on PR rows only; issue rows never get the marker.
            ['branch-' + index, 'ci-' + index].forEach(id => {
                const cell = document.getElementById(id);
                if (!cell || !cell.classList.contains('status-loading')) return;
                cell.classList.remove('status-loading');
                cell.textContent = '';
            });
            const cell = document.getElementById('status-' + index);
            if (!cell) return;
            const statusSpan = cell.querySelector('.status-text');
            if (!statusSpan) return;
            statusSpan.className = 'status-text';
            statusSpan.textContent = text;
            cell.className = 'status-col status-bad';
        }

        onSSE(eventSource, 'pr-details', data => {
            const branchCell = document.getElementById('branch-' + data.index);
            if (branchCell) {
                branchCell.classList.remove('status-loading');
                const branch = data.branch;
                branchCell.innerHTML = '<span class="branch-name" onclick="copyBranch(this)" title="Click to copy">' + branch.replaceAll('&','&amp;').replaceAll('<','&lt;') + '</span>';
            }
            const ciCell = document.getElementById('ci-' + data.index);
            if (ciCell) {
                ciCell.classList.remove('status-loading');
                if (data.failing && data.failing.length) {
                    ciCell.innerHTML = data.failing.map(check => {
                        const name = (check.name || check.context || 'ci').replace(/^ci\/circleci:\s*/i, '').replaceAll('&','&amp;').replaceAll('<','&lt;');
                        const url = check.detailsUrl || check.targetUrl || '';
                        return url ? '<a class="ci-link" href="' + url.replaceAll('"','&quot;') + '">' + name + '</a>' : '<span class="ci-link">' + name + '</span>';
                    }).join('<br>');
                } else {
                    ciCell.textContent = '';
                }
            }
            pendingScanQueue.push(data.index); drainScanQueue();
            // Checkout items: prepend PR link to title, update chips with refined diverge status
            if (data.prTitle) {
                const titleCell = document.getElementById('title-' + data.index);
                if (titleCell) {
                    const prLink = '<a href="' + data.prUrl + '">#' + data.prNumber + ' ' + data.prTitle.replace(/&/g,'&amp;').replace(/</g,'&lt;') + '</a>'
                        + (data.prState ? makeChip(data.prState, STATE_TONES[data.prState] || 'grey') : '');
                    titleCell.innerHTML = prLink + '<br>' + titleCell.innerHTML;
                }
                const daysCell = document.getElementById('days-' + data.index);
                if (daysCell && data.prDays !== undefined) {
                    daysCell.textContent = data.prDays + 'd';
                    daysCell.className = 'days-col days-' + (data.prDays <= 3 ? 'good' : data.prDays <= 14 ? 'warning' : 'bad');
                }
            }
            if (data.divergeStatus !== undefined) {
                const branchCell = document.getElementById('branch-' + data.index);
                if (branchCell) {
                    branchCell.querySelectorAll('.chip').forEach(c => c.remove());
                    branchCell.innerHTML += renderCloneChips(data);
                }
            }
        });

        onSSE(eventSource, 'ai-log', data => {
            const logEl = document.getElementById('ai-log-' + data.index);
            logEl.textContent += data.text;
            const tooltip = document.getElementById('prompt-tooltip-' + data.index);
            if (tooltip) tooltip.textContent = logEl.textContent;
        });

        onSSE(eventSource, 'ai-done', data => {
            if (phaseTimers[data.index]) { clearInterval(phaseTimers[data.index]); delete phaseTimers[data.index]; }
            const cell = document.getElementById('status-' + data.index);
            if (data.lastCommentAt) {
                const row = cell.closest('tr');
                if (row) row.setAttribute('data-last-comment', data.lastCommentAt);
            }
            const logDiv = document.getElementById('ai-log-' + data.index);
            logDiv.textContent += '\\n--- Result ---\\n' + JSON.stringify({statusText: data.statusText, statusClass: data.statusClass, correspondence: data.correspondence}, null, 2);
            const copyBtn = cell.querySelector('.copy-prompt');
            if (copyBtn) copyBtn.setAttribute('data-preview', logDiv.textContent.slice(0, 500) + (logDiv.textContent.length > 500 ? '...' : ''));
            const statusSpan = cell.querySelector('.status-text');
            statusSpan.className = 'status-text';
            statusSpan.textContent = data.statusText;
            cell.className = 'status-col status-' + data.statusClass;
            // Render correspondence citations
            const corrDiv = document.getElementById('corr-' + data.index);
            if (corrDiv && data.correspondence && data.correspondence.length) {
                corrDiv.innerHTML = data.correspondence.map(entry => {
                    const author = (entry.author || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
                    const text = (entry.text || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
                    const textHtml = entry.url ? '<a href="' + entry.url + '" target="_blank">' + text + '</a>' : text;
                    return '<div class="corr-entry"><span class="corr-author">@' + author + ':</span> ' + textHtml + '</div>';
                }).join('');
            }
            const archBtn = document.getElementById('archive-btn-' + data.index);
            if (archBtn) {
                const urlEsc = archBtn.closest('tr').getAttribute('data-url');
                archBtn.classList.remove('action-btn-disabled');
                archBtn.setAttribute('onclick', "archiveItem('" + urlEsc.replace(/'/g, '&#39;') + "', this)");
                archBtn.innerHTML = 'ARCHIVE<span class="archive-tooltip">YOU WILL NOT SEE UPDATES FOR THIS PR!!!</span>';
            }
            // AI says this item is unimportant — hide and update info (unless user marked it important)
            if (data.autoArchive) {
                const aiRow = cell.closest('tr');
                if (aiRow && !aiRow.getAttribute('data-archived') && !aiRow.getAttribute('data-unimportant') && !aiRow.getAttribute('data-marked-important')) {
                    aiRow.setAttribute('data-unimportant', '1');
                    aiRow.style.display = 'none';
                    updateHeadingCount(aiRow, -1);
                    updateCorrespondenceTab();
                    updateInfoCount('unimportant', 1);
                }
            }
        });

        // NOT via onSSE: an 'ai-error' payload always carries `error`, and onSSE
        // short-circuits on that, so the handler it wraps could never run. We
        // still log through the same console.error path onSSE would have used.
        // The text is fixed (never the message) so both A/B sides render the
        // same pixels — the detail is in the dev console.
        eventSource.addEventListener('ai-error', event => {
            const data = JSON.parse(event.data);
            console.error(data.error);
            releaseRow(data.index, 'failed — see dev console');
        });

        function handleNewComments(url, opts) {
            const rows = document.querySelectorAll('#tab-correspondence tr[data-url="' + url.replace(/"/g, '\\"') + '"]');
            rows.forEach(row => {
                opts.attrs.forEach(attr => row.removeAttribute(attr));
                row.style.display = '';
                updateHeadingCount(row, 1);
                if (opts.onRow) opts.onRow(row);
                const rowIdx = parseInt(row.getAttribute('data-idx'));
                if (!isNaN(rowIdx) && !enqueued[rowIdx]) {
                    enqueued[rowIdx] = true;
                    pendingEnqueue.push(rowIdx);
                    if (!enqueueTimer) enqueueTimer = setTimeout(flushEnqueue, 50);
                }
            });
            updateInfoCount(opts.infoPrefix, -1);
            updateCorrespondenceTab();
        }

        onSSE(eventSource, 'auto-unarchive', data => {
            handleNewComments(data.url, {
                attrs: ['data-archived'],
                infoPrefix: 'archive',
                onRow: row => {
                    const titleCol = row.querySelector('.title-col');
                    if (titleCol && !titleCol.querySelector('.unarchived-badge')) {
                        titleCol.insertAdjacentHTML('beforeend', makeChip('unarchived: new comments', 'yellow', 'unarchived-badge'));
                    }
                },
            });
        });

        onSSE(eventSource, 'reset-unimportant', data => {
            handleNewComments(data.url, {
                attrs: ['data-unimportant', 'data-marked-important'],
                infoPrefix: 'unimportant',
                onRow: row => {
                    row.querySelector('.important-badge')?.remove();
                },
            });
        });

        eventSource.onerror = () => {
            if (eventSource.readyState === EventSource.CLOSED) return;
            eventSource.close();
            console.error('AI stream connection lost');
        };

        document.querySelectorAll('.status-text').forEach(span => span.classList.add('loading'));

        // Lazy-load: only request AI processing for items visible in the viewport
        const enqueued = {};
        const pendingEnqueue = [];
        let enqueueTimer = null;

        // The stream must be REGISTERED server-side before we enqueue against it.
        // new EventSource() returns immediately but the connection is async, and
        // the server only records the sid when it handles that request — so a
        // fixed 50ms wait was a bet on the server being quick. Under load it lost,
        // and /api/ai-enqueue answered 500 "No open AI stream for sid=…", leaving
        // every row stuck on "queued…". Wait for the actual 'open' event instead
        // of guessing a delay.
        // Seed from readyState, do not rely on the event alone: the EventSource is
        // created ~280 lines earlier, so on a fast local connection 'open' can
        // fire before this listener is attached — and then nothing would ever
        // flush the queue. Checking both covers either order.
        let streamOpen = eventSource.readyState === EventSource.OPEN;
        eventSource.addEventListener('open', () => {
            streamOpen = true;
            if (pendingEnqueue.length) flushEnqueue();
        });

        function flushEnqueue() {
            enqueueTimer = null;
            if (pendingEnqueue.length === 0) return;
            // Not open yet: the 'open' handler above will call back.
            if (!streamOpen) return;
            const indices = pendingEnqueue.slice();
            pendingEnqueue.length = 0;
            fetch('/api/ai-enqueue', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({ indices, sid: AI_STREAM_ID })
            }).then(resp => { if (!resp.ok) return resp.json().then(data => { throw new Error(data.error || 'HTTP ' + resp.status); }); });
        }

        const observer = new IntersectionObserver(entries => {
            entries.forEach(entry => {
                if (!entry.isIntersecting) return;
                const rowIdx = parseInt(entry.target.getAttribute('data-idx'));
                if (isNaN(rowIdx) || enqueued[rowIdx]) return;
                enqueued[rowIdx] = true;
                pendingEnqueue.push(rowIdx);
                observer.unobserve(entry.target);
            });
            if (pendingEnqueue.length > 0 && !enqueueTimer) {
                enqueueTimer = setTimeout(flushEnqueue, 50);
            }
        }, { rootMargin: '200%' });

        document.querySelectorAll('[id^="status-"]').forEach(cell => {
            const cellIdx = parseInt(cell.id.replace('status-', ''));
            const row = cell.closest('tr');
            if (row) {
                row.setAttribute('data-idx', cellIdx);
                observer.observe(row);
            }
        });
