-- The agent PC's addresses, updated on every heartbeat: public = the IP the Worker sees
-- (CF-Connecting-IP), local = the PC's LAN IPv4 (agents 0.1.7+).
ALTER TABLE agents ADD COLUMN public_ip TEXT;
ALTER TABLE agents ADD COLUMN local_ip TEXT;
