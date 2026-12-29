import * as RadixTooltip from "@radix-ui/react-tooltip";
import React from "react";

export const TooltipProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <RadixTooltip.Provider delayDuration={500} skipDelayDuration={120}>
    {children}
  </RadixTooltip.Provider>
);

interface TooltipProps {
  label: string;
  shortcut?: string;
  about?: string;
  side?: "top" | "bottom" | "left" | "right";
  children: React.ReactNode;
}

export const Tooltip: React.FC<TooltipProps> = ({ label, shortcut, about, side = "bottom", children }) => {
  return (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content className="rf-tooltip" side={side} sideOffset={6}>
          <span>
            {label}
            {about && <small>{about}</small>}
          </span>
          {shortcut && <kbd className="rf-kbd">{shortcut}</kbd>}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
};
