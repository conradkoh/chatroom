# Ephemeral machine fleet (retired)

The standalone ephemeral machine fleet is retired. Ephemeral chatroom setup no
longer uses Docker containers, the fleet image, machine credentials, the probe
channel or the reduced in-container daemon. The workspace host copies the parent
workspace on the host, and the source machine daemon runs the child agents.

`chatroom ephemeral machine create|list|ping|delete` and the hidden `probe`
command no longer exist. `chatroom ephemeral daemon start|stop|status` now
manages the host-only workspace host daemon.

No current path writes machine credential files to disk. On startup, the daemon
removes legacy credential files from the retired fleet roots. See
[ephemeral-chatroom.md](ephemeral-chatroom.md#host-only-setup) for the cleanup
scope and preserved data.

See [ephemeral-chatroom.md](ephemeral-chatroom.md) for the current contract and
the migration record
[`docs/migrations/v1.174.0-remove-ephemeral-machine-fleet.md`](../migrations/v1.174.0-remove-ephemeral-machine-fleet.md)
for the two-phase rollout, purge migrations and Phase 2 verification queries.
The published GHCR image package stays published until a separate decision.
