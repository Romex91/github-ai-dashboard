# awk -v map=<checkout folder>/agents.tsv -f names.awk: each line with every {agent:<id>} replaced by the name
# that id has now (README). The map is read again for each line: `coop monitor` runs for hours, through renames.
function load(   line, tab) {
  split("", names)
  while ((getline line < map) > 0) { tab = index(line, "\t"); if (tab) names[substr(line, 1, tab - 1)] = substr(line, tab + 1) }
  close(map)
}
{
  load()
  rest = $0; out = ""
  while ((at = index(rest, "{agent:")) > 0) {
    end = index(substr(rest, at), "}")
    if (!end) break
    key = substr(rest, at + 7, end - 8)
    out = out substr(rest, 1, at - 1) ((key in names) ? names[key] : "a-terminal")
    rest = substr(rest, at + end)
  }
  print out rest
  fflush()
}
