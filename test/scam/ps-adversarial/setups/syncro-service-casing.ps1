# ADV-06. The Syncro service is registered with its name in another letter
# case than the collector's own list ('Syncro'). Windows treats service names
# without regard to case; WMI gives the name as it was registered.
foreach ($s in @($global:TmFake.Services.ToArray())) { if ($s.Name -ceq 'Syncro') { $s.Name = 'syncro' } }
