# Independent service tests

Match each omq module with <module>.unit.test.py. Use a temporary private directory,
an injected clock and fake process / network adapters for fast tests. Component tests
exercise cooperating modules and real temporary SQLite. Only integration tests run
real commands and loopback servers. Use positive readiness signals, bounded waits,
unique credentials, temporary ports and cleanup even after failure.
