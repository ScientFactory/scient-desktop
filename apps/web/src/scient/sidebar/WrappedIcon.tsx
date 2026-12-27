import { GiftIcon } from "lucide-react";
import { useWrappedUnopened } from "../../state/wrappedNotice";

export function WrappedIcon() {
  const unopened = useWrappedUnopened();
  return (
    <>
      <GiftIcon />
      {unopened ? (
        <span
          aria-hidden
          className="absolute end-1 top-1 size-2 rounded-full bg-primary ring-2 ring-sidebar"
        />
      ) : null}
    </>
  );
}
