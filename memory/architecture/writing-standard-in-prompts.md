---
type: decision-log
title: Writing standard in prompts
description: Chatroom delivers the shared writing standard through rendered agent prompts.
tags: [chatroom, prompts, writing-standard]
status: active
---

# Writing standard in prompts

## Context

The Chatroom command-line interface serves many repositories. Agents need the same writing guidance in each project.

## Decision

The writing standard lives in the prompt layer. Each agent receives the rule in its rendered prompt. Keep the rule out of repository documentation so it has one source across projects.

The prompt snapshots and the cross-role audit enforce the rule's delivery and the prompt engineer's propagation duty.
