/** `host:port` for a flex container. Only the host is truncated: a port that is cut off reads as another port. */
export function HostPortLabel({ host, port }: { host: string; port: number }) {
  return (
    <>
      <span className="truncate">{host}</span>
      <span className="shrink-0">{`:${port}`}</span>
    </>
  );
}
