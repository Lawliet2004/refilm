import React from "react";
import * as RadixTooltip from "@radix-ui/react-tooltip";

export const TooltipProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <RadixTooltip.Provider delayDuration={500} skipDelayDuration={120}>
    {children}
  </RadixTooltip.Provider>
);

interface TooltipProps {
  label: string;
  shortcut?: string;
  side?: "top" | "bottom" | "left" | "right";
  children: React.ReactNode;
}

export const Tooltip: React.FC<TooltipProps> = ({ label, shortcut, side = "bottom", children }) => {
  return (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content className="rf-tooltip" side={side} sideOffset={6}>
          <span>{label}</span>
          {shortcut && <kbd className="rf-kbd">{shortcut}</kbd>}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
};
