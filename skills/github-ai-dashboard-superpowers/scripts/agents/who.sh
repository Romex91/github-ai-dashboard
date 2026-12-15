# Sourced by coop and status: `who <the name the agent gave>` sets $who, what its line is written under (README).
# Outside a tmux terminal, the name itself. In one, the terminal's id; and the terminal takes the agent's name
# when the agent first gives one (unless the user typed the terminal's name), and whenever it gives a new one.
who() {
  who=$1
  [ -n "${TMUX:-}" ] || return 0
  _t=${TMUX_PANE:-}
  _key=$(tmux display-message -p -t "$_t" '#{session_id}@#{session_created}')
  _cur=$(tmux display-message -p -t "$_t" '#S')
  _said=$(tmux display-message -p -t "$_t" '#{@ghs_said}')
  _auto=$(tmux display-message -p -t "$_t" '#{@ghs_autoname}')
  if { [ -z "$_said" ] && [ "$_auto" != typed ]; } || { [ -n "$_said" ] && [ "$1" != "$_said" ]; }; then
    # tmux refuses "." and ":" in a session name, and a name another session has.
    _want=$(printf %s "$1" | tr '.:' '--')
    if [ "$_want" != "$_cur" ]; then
      _new=$_want _n=2
      while tmux has-session -t "=$_new" 2>/dev/null; do _new="$_want-$_n" _n=$((_n + 1)); done
      tmux rename-session -t "$_t" "$_new"
      _cur=$_new
    fi
    # The AI that names terminals leaves an agent's name alone.
    tmux set-option -t "$_t" @ghs_autoname agent
  fi
  tmux set-option -t "$_t" @ghs_said "$1"
  sh "$(dirname "$0")/agents/name.sh" "$dir" "$_key" "$_cur"
  who="{agent:$_key}"
}
