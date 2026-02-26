#!/bin/bash
cd /root/.openclaw/workspace
node stats-collector.js 2>&1 | tail -3
