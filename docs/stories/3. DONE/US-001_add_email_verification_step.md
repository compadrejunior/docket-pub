---
id: US-001
title: Add email verification step
epic: Onboarding
size: M
priority: high
mvp: yes
depends_on: []
started: 2026-07-10
completed: 2026-07-14
date_confidence: exact
---

# Add email verification step

## Story

As a new user, I want to verify my email address during signup, so that the product can trust the
account is reachable before granting full access.

## Acceptance criteria

- A verification email is sent immediately after signup.
- The account is limited to a reduced feature set until the email is verified.
- The verification link expires after 24 hours and can be resent.
