'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionMutation, useSessionQuery } from 'convex-helpers/react/sessions';
import { AlertCircle, Users } from 'lucide-react';
import { useCallback, useState } from 'react';

import { AdminListSkeleton } from '@/app/app/admin/AdminListSkeleton';
import { SYSTEM_ADMIN_ACCESS_PERMISSION, useHasPermission } from '@/application/auth';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { describeError } from '@/lib/errors';

type EffectiveRole = 'standard_user' | 'admin' | 'system_admin';

const ROLE_LABELS: Record<EffectiveRole, string> = {
  standard_user: 'Standard User',
  admin: 'Admin',
  system_admin: 'System Administrator',
};

const TYPE_LABELS: Record<'full' | 'anonymous', string> = {
  full: 'Full',
  anonymous: 'Anonymous',
};

export default function UserRolesPage() {
  const users = useSessionQuery(api.admin.users.listUsers);
  const updateRoles = useSessionMutation(api.admin.users.updateUserRoles);
  const [savingUserId, setSavingUserId] = useState<Id<'users'> | null>(null);
  const [roleError, setRoleError] = useState<string | null>(null);
  const canManageSystemAdmins = useHasPermission(SYSTEM_ADMIN_ACCESS_PERMISSION);
  const assignableRoles = (Object.keys(ROLE_LABELS) as EffectiveRole[]).filter(
    (r) => canManageSystemAdmins || r !== 'system_admin'
  );

  const handleRoleChange = useCallback(
    async (userId: Id<'users'>, effectiveRole: EffectiveRole) => {
      setRoleError(null);
      setSavingUserId(userId);
      try {
        await updateRoles({ userId, effectiveRole });
      } catch (error) {
        setRoleError(describeError(error, { fallback: 'Failed to update role' }).message);
      } finally {
        setSavingUserId(null);
      }
    },
    [updateRoles]
  );

  const isLoading = users === undefined;

  return (
    <div className="pt-6 space-y-4 md:space-y-6">
      <div className="space-y-2">
        <h1 className="text-2xl md:text-3xl font-bold">User Roles</h1>
        <p className="text-sm md:text-base text-chatroom-text-muted">
          View and assign roles for all users
        </p>
      </div>

      {roleError && (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertDescription>{roleError}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Users className="h-5 w-5" />
            All Users
          </CardTitle>
          <CardDescription>
            Assign an effective role. Changes apply on the user&apos;s next session refresh.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <AdminListSkeleton />
          ) : users.length === 0 ? (
            <p className="text-sm text-chatroom-text-muted">No users found.</p>
          ) : (
            <div className="space-y-3">
              {users.map((user) => (
                <div
                  key={user._id}
                  className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 rounded-none border p-3"
                >
                  <div className="min-w-0 space-y-1">
                    <p className="font-medium truncate">{user.name}</p>
                    <div className="flex items-center gap-2 text-xs text-chatroom-text-muted">
                      {user.email && <span className="truncate">{user.email}</span>}
                      <Badge variant="outline">{TYPE_LABELS[user.type]}</Badge>
                    </div>
                  </div>
                  <Select
                    value={user.effectiveRole}
                    onValueChange={(value) => handleRoleChange(user._id, value as EffectiveRole)}
                    disabled={savingUserId === user._id}
                  >
                    <SelectTrigger className="w-full sm:w-[200px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {assignableRoles.map((role) => (
                        <SelectItem key={role} value={role}>
                          {ROLE_LABELS[role]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
