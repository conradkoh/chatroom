import { Loader2 } from 'lucide-react';

export function AuthPageLoading() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-4 md:p-24">
      <div className="flex flex-col items-center gap-2">
        <Loader2 className="h-8 w-8 animate-spin motion-reduce:animate-none text-chatroom-accent" />
        <p className="text-sm text-chatroom-text-muted">Loading...</p>
      </div>
    </main>
  );
}
