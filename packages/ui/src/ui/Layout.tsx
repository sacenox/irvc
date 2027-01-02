import type { ReactNode } from "react";
import { cn } from "cn";

export function Section({
  label,
  id,
  className,
  children,
}: {
  label: string;
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className={cn("space-y-2", className)}>
      <h2 className="section-label px-0">{label}</h2>
      <div className="space-y-1">{children}</div>
    </section>
  );
}

export function Centered({ children }: { children: ReactNode }) {
  return <div className="grid flex-1 place-items-center p-6 text-sm text-muted">{children}</div>;
}
