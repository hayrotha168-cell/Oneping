import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { ApiError, api } from './api';
import { FullPageMessage } from '../components/ui';

export const ME_KEY = ['me'] as const;

/** Resolves to null when not logged in (instead of throwing). */
export async function fetchMe() {
  try {
    return await api.me();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}

export function useMe() {
  return useQuery({ queryKey: ME_KEY, queryFn: fetchMe, staleTime: 60_000 });
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const me = useMe();
  const location = useLocation();
  if (me.isPending) return <FullPageMessage>Loading…</FullPageMessage>;
  if (me.isError) return <FullPageMessage>{me.error.message}</FullPageMessage>;
  if (!me.data) return <Navigate to="/login" replace state={{ from: location }} />;
  return <>{children}</>;
}
