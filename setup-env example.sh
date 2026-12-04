#!/bin/bash
## Optional local configuration: copy to setup-env.sh and source it.
## Lines with ## describe; lines with "# export" are the variables, set to their default.
## To change one, remove its "# " and edit the value.

## API port, read by the Go server and by the Vite dev server (npm run dev)
# export PORT=8080

## Stem separation: auto (GPU if available), cpu, cuda, cuda-fast (mixed precision) or off
# export STEMS_DEVICE=auto

## GPU index, when the machine has more than one (setting it implies cuda)
# export STEMS_CUDA_DEVICE=0

## Bearer token an MCP client sends to the agent bridge (a new one at each start when unset)
# export AGENT_TOKEN=

## Show the agent switch in the status bar (npm run dev)
# export VITE_AGENT=true
