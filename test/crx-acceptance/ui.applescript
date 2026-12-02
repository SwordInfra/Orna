-- Real UI actions, restricted to disposable CI test dialogs. Never alter TCC.
on run argv
 set appName to item 1 of argv
 set modeName to item 2 of argv
 set testTitle to item 3 of argv
 tell application "System Events"
  if not (exists process appName) then return "process unavailable"
  tell process appName
   set frontmost to true
   set nodes to entire contents of windows
   set foundTitle to false
   set descriptions to {}
   repeat with n in nodes
    try
     set nm to name of n as text
     if nm contains testTitle then set foundTitle to true
     set end of descriptions to ((role of n as text) & ": " & nm)
    end try
   end repeat
   if modeName is "inspect" then return descriptions
   if not foundTitle then return "test title not visible"
   repeat with n in nodes
    try
     set nm to name of n as text
     set rl to role of n as text
     if modeName is "profile" then
      if rl is "AXButton" and (nm is "Install" or nm is "Install…") then
       click n
       return "clicked profile Install"
      end if
     else if modeName is "browser" then
      if rl is "AXButton" and (nm is "Add extension" or nm is "Add") then
       click n
       return "clicked browser Add extension"
      end if
     end if
    end try
   end repeat
   if modeName is "profile" then
    repeat with n in nodes
     try
      set nm to name of n as text
      if nm is testTitle then
       perform action "AXPress" of n
       delay 0.2
       perform action "AXPress" of n
       return "opened test profile"
      end if
     end try
    end repeat
   end if
   return "no matching action"
  end tell
 end tell
end run
