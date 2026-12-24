# Account Recovery

This guide explains how to restore access to a user account.

The old service desk endpoints (`findUserByName` and `generateTempLoginCode`) are removed.

## Operator - Copy the user's recovery code

Pre-requisites: access to the Convex dashboard. The user's name.

1. Open the Convex dashboard.
2. Open the `users` table.
3. Find the user row by name.
4. Copy the `recoveryCode` value.
5. Give the recovery code to the user.

If the `recoveryCode` value is empty, the user must sign in on a device that still has a session. Ask the user to open Profile, find the "Account Recovery" section, and click "Reveal Recovery Code".

## User - Recover an account with a recovery code

1. Open the `/recover` page.
2. Paste the recovery code.
3. Click "Recover Account".

## User - Enter a temporary login code

A signed-in user creates a temporary login code in Profile with "Generate Login Code", or from the CLI with `chatroom auth login-url`.

1. Go to the login page.
2. Click "Login with Code" > "Enter Login Code".
3. Enter the code.
