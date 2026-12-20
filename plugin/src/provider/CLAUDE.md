# Queue provider

Keep machine discovery separate from HTTP and from process ownership. Use project configuration
for endpoints. Never execute arbitrary workspace files or replace a process started outside
the plugin. Validate writes against a fresh snapshot. Test writes against disposable servers.
