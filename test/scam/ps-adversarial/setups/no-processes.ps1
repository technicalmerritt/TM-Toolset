# ADV-05. WMI answers the question about running programs with nothing at
# all (no error). A PC always has running programs, so this is a broken
# answer, not an empty PC.
$global:TmFake.Processes.Clear()
