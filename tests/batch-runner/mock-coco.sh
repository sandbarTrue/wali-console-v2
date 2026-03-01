#!/bin/bash
# mock-coco.sh - Mock coco engine for testing

# Parse args to get task name
TASK=""
while [[ $# -gt 0 ]]; do
  case $1 in
    -p) TASK="$2"; shift 2 ;;
    *) shift ;;
  esac
done

echo "[MOCK-COCO] Starting task: $TASK"
echo "[MOCK-COCO] Working..."
sleep 2
echo "[MOCK-COCO] Finished task: $TASK"
exit 0