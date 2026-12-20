# Runtime and tests

The worker owns discovery, the provider and the badge. Only protocol data crosses to the
HTML panel. Treat queue labels as plain text. Keep the rendering functions independent of
Orca so DOM tests can exercise them. Use `<component>.<level>.test.ts` beside each component.
Keep fixtures synthetic and bind HTTP tests only to loopback. Run the focused tests and check
the panel in a narrow sidebar. Document protocol changes in the architecture guide.
