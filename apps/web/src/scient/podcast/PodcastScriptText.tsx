import type { PodcastLanguage } from "@t3tools/contracts/scient/chatGptDictation";
import { cn } from "~/lib/utils";

export function PodcastScriptText({
  children,
  language,
  className,
}: {
  children: string;
  language?: PodcastLanguage | undefined;
  className?: string;
}) {
  return (
    <p
      lang={language}
      dir={language === "he" ? "rtl" : "auto"}
      className={cn("whitespace-pre-wrap break-words text-start", className)}
    >
      {children}
    </p>
  );
}
