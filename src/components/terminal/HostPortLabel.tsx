/** `host:port` for a flex container. Only the host is truncated: a port that is cut off reads as another port. */
export function HostPortLabel({ address }: { address: string }) {
  const portStart = address.lastIndexOf(":");
  return (
    <>
      <span className="truncate">{address.slice(0, portStart)}</span>
      <span className="shrink-0">{address.slice(portStart)}</span>
    </>
  );
}
