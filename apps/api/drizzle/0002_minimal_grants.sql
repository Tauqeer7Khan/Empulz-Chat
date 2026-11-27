-- Explicitly revoke all privileges from empulz_app on core tables
REVOKE ALL ON TABLE workspaces, workspace_members, audit_logs, users FROM empulz_app;

-- Grant minimal effective privileges to empulz_app (no more, no less)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE workspaces TO empulz_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE workspace_members TO empulz_app;
GRANT SELECT, INSERT ON TABLE audit_logs TO empulz_app;
GRANT SELECT, INSERT, UPDATE ON TABLE users TO empulz_app;
