-- CI-only read-only tab identity and selection of the already-open observer.
-- Never execute JavaScript, change permissions, reload policies, or open tabs.
on run argv
 set modeName to item 1 of argv
 tell application "Microsoft Edge"
  if modeName is "policy" then
   repeat with w in windows
    set i to 0
    repeat with t in tabs of w
     set i to i + 1
     if (URL of t is "edge://policy/" or URL of t is "edge://policy") then
      set active tab index of w to i
      set index of w to 1
      activate
      return "selected existing policy tab"
     end if
    end repeat
   end repeat
   error "Existing policy observer not found"
  end if
  set rows to {}
  repeat with w in windows
   set wid to id of w
   repeat with t in tabs of w
    set u to URL of t as text
    -- The test opens only internal URLs; reject other data rather than
    -- hand-encode arbitrary strings as JSON.
    if u contains quote or u contains (ASCII character 92) or u contains linefeed then error "Unexpected tab URL"
    set end of rows to "{\"window\":" & wid & ",\"tab\":" & (id of t) & ",\"url\":\"" & u & "\"}"
   end repeat
  end repeat
  set AppleScript's text item delimiters to ","
  return "[" & (rows as text) & "]"
 end tell
end run
