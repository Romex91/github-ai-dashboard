# tmux-picker.sh — sourced at the top of ~/.bashrc and ~/.zshrc (the GitHub AI
# Dashboard adds that line). Works in bash and zsh.
#
# A terminal opened in VS Code inside a git checkout lands in a tmux session of
# that checkout, with no menu and nothing to type:
#
#   - the 1st terminal attaches to the checkout's oldest session,
#   - the 2nd to the next one, and so on,
#   - one more terminal than there are sessions starts a new session.
#
# So closing VS Code loses nothing, reopening its terminals brings every session
# back, and the dashboard's "tmux terminals" dialog shows the same sessions.
#
# Which session a VS Code terminal holds is tracked by PID: each terminal's shell
# writes the session it took into <git dir>/ai-dashboard/vscode-terminals/<its pid>.
# A file whose PID is gone is a closed terminal, and its session is free again.
#
# It stays out of: shells already in tmux, shells without a terminal, VS Code's
# hidden environment-reading shell, AI agent shells, folders that are not a git
# checkout, machines without tmux. GHD_TMUX_PICKER_DISABLE=1 switches it off.
#
# When a VS Code terminal in a checkout does NOT become a tmux session, it says
# why in one grey line: a terminal that silently stays a plain shell looks
# exactly like a picker that was never installed.

# Variables AI coding agents set in their shells. A tmux client there would hang the agent.
# Succeeds in an agent's shell, and leaves the variable that says so in $_ghd_var.
_ghd_picker_in_agent() {
  for _ghd_var in AGENT AI_AGENT CLAUDECODE CLAUDE_CODE_ENTRYPOINT CODEX CODEX_CLI CODEX_SANDBOX CODEX_THREAD_ID \
    CURSOR_AGENT GEMINI_CLI CLINE_ACTIVE OPENCODE OPENCODE_CLIENT AMP_CURRENT_THREAD_ID AUGMENT_AGENT KIRO_AGENT_PATH TRAE_AI_SHELL_ID; do
    eval "[ -n \"\${$_ghd_var:-}\" ]" && return 0
  done
  return 1
}

# Every tmux call goes through the skill's resolver (scripts/tmux, next to this
# file where the dashboard installs it): the tmux that can talk to the user's
# running server, whichever the PATH finds first.
_ghd_tmux() { sh "$HOME/.claude/skills/github-ai-dashboard-superpowers/scripts/tmux" "$@"; }

_ghd_picker_says() {
  printf '\033[2mgithub-ai-dashboard: this terminal is not a tmux session: %s\033[0m\n' "$1"
}

_ghd_picker() {
  _ghd_top=$(git rev-parse --show-toplevel 2>/dev/null) || return 0
  if _ghd_picker_in_agent; then
    _ghd_picker_says "\$$_ghd_var is set, which marks an AI agent's shell (was VS Code started from one?)"
    return 0
  fi
  if ! _ghd_tmux --path >/dev/null; then
    _ghd_picker_says "no tmux on the PATH when the first line of the rc file runs ($PATH), nor in Homebrew's folders"
    return 0
  fi
  _ghd_dir="$(git rev-parse --absolute-git-dir)/ai-dashboard/vscode-terminals"
  if ! mkdir -p "$_ghd_dir"; then
    _ghd_picker_says "cannot create $_ghd_dir"
    return 0
  fi

  # VS Code restores all its terminals at once: without a lock two of them take
  # the same session. A lock older than 5 seconds belongs to a shell that died.
  _ghd_tries=0
  until mkdir "$_ghd_dir/lock" 2>/dev/null; do
    _ghd_tries=$((_ghd_tries + 1))
    [ "$_ghd_tries" -gt 50 ] && rmdir "$_ghd_dir/lock" 2>/dev/null
    # Still no lock after the stale one was cleared: the folder cannot be written
    # (read-only checkout, full disk). An ordinary shell beats a terminal that
    # never shows a prompt.
    if [ "$_ghd_tries" -gt 60 ]; then
      _ghd_picker_says "cannot take the lock in $_ghd_dir"
      return 0
    fi
    sleep 0.1
  done

  # The sessions held by VS Code terminals that are still open.
  _ghd_held=' '
  for _ghd_pid in $(ls "$_ghd_dir" | grep '^[0-9][0-9]*$'); do
    if kill -0 "$_ghd_pid" 2>/dev/null; then
      _ghd_held="$_ghd_held$(cat "$_ghd_dir/$_ghd_pid") "
    else
      rm -f "$_ghd_dir/$_ghd_pid"
    fi
  done

  # This checkout's sessions, oldest first: the first one nobody holds.
  _ghd_session=''
  for _ghd_id in $(_ghd_tmux list-sessions -F '#{session_id}	#{@ghs_checkout}' 2>/dev/null |
    awk -F '\t' -v top="$_ghd_top" '$2 == top { print substr($1, 2) }' | sort -n); do
    case "$_ghd_held" in
      *" \$$_ghd_id "*) ;;
      *) _ghd_session="\$$_ghd_id"; break ;;
    esac
  done

  # None free: a new one, tagged the way the dashboard tags its own, so it is
  # listed there and named there, passing its title (Claude Code's status) on
  # to the VS Code tab, and scrolling its history with the wheel.
  if [ -z "$_ghd_session" ]; then
    _ghd_session=$(_ghd_tmux new-session -d -P -F '#{session_id}' -s "new-terminal-$$" -c "$_ghd_top" 2>/dev/null) &&
      _ghd_tmux set-option -t "$_ghd_session" @ghs_checkout "$_ghd_top" \; set-option -t "$_ghd_session" @ghs_autoname 1 \
        \; set-option -t "$_ghd_session" set-titles on \; set-option -t "$_ghd_session" set-titles-string '#{?#{==:#{pane_title},#{host}},#S,#T}' \; set-option -t "$_ghd_session" mouse on
  fi

  [ -n "$_ghd_session" ] && printf '%s\n' "$_ghd_session" > "$_ghd_dir/$$"
  rmdir "$_ghd_dir/lock" 2>/dev/null
  if [ -z "$_ghd_session" ]; then
    _ghd_picker_says "tmux could not start a session in $_ghd_top"
    return 0
  fi

  # Shown here and in the dashboard at once, the session is as wide as the
  # NARROWER of the two, so either can be made narrower and the other follows.
  # The dashboard sets the same when it attaches (tmux.ts).
  _ghd_tmux set-option -w -t "$_ghd_session" window-size smallest
  # The terminal IS the session from here on: when tmux ends — the session
  # exited, or you detached — the terminal closes. If tmux could not attach,
  # this stays an ordinary shell.
  _ghd_tmux attach-session -t "$_ghd_session" && exit
  rm -f "$_ghd_dir/$$"
  _ghd_picker_says "tmux could not attach to $_ghd_session (its message is above)"
}

case $- in
  *i*)
    if [ -t 0 ] && [ -t 1 ] && [ -z "${TMUX:-}" ] && [ "${TERM_PROGRAM:-}" = vscode ] &&
      [ -z "${VSCODE_RESOLVING_ENVIRONMENT:-}" ] && [ -z "${GHD_TMUX_PICKER_DISABLE:-}" ]; then
      _ghd_picker
    fi
    ;;
esac
