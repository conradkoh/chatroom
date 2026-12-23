# Chatroom Workspace Configuration Service

Daemon-local source of truth for workspace configuration reads — currently the
agent runtime config (`agentHarness`, `model`, `workingDir`) per
`(chatroomId, role)`.

The applied configuration map is durable in `inboxes.sqlite`. The machine
action stream (`api.daemon.machineActionStream`) delivers configuration entries
in per-machine `seq` order with one durable cursor; the service persists the
applied map before the cursor advances and never acks an entry it did not
apply. Convex launch requests remain authoritative records; this service never
reads them directly.

Future workspace settings arrive on the same ordered stream — never as task
payloads or direct cross-DB subscriptions.

Consumers: task delivery (`decideNextDelivery` resolves runtime config here at
decision time). The agent process service must not depend on this service — it
executes the config it is given at spawn time.
