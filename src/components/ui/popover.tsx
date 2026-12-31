"use client"

import * as React from "react"
import { Popover as PopoverPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { useSafeAreaPadding } from "@/lib/hooks/use-safe-area-padding"
import { useBackClosableOpen } from "@/lib/overlay-history"

/** A popover is a dialog, and has the name of the button that opens it unless it gets its own. */
const TriggerIdContext = React.createContext<string | undefined>(undefined)

function Popover({
  backCloses = true,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root> & {
  /** False for a pop-up that follows hover or typing (a preview, suggestions
   *  under a field), not one the user opened: each would put a Back entry on
   *  history and take it off again as the pointer or the text moves. */
  backCloses?: boolean
}) {
  const triggerId = React.useId()
  return (
    <TriggerIdContext.Provider value={triggerId}>
      {backCloses ? <BackClosablePopover {...props} /> : <PopoverPrimitive.Root data-slot="popover" {...props} />}
    </TriggerIdContext.Provider>
  )
}

function BackClosablePopover({
  open: openProp,
  defaultOpen,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  // Back closes the pop-up first (see overlay-history).
  const [open, setOpen] = useBackClosableOpen(openProp, defaultOpen, onOpenChange)
  return <PopoverPrimitive.Root data-slot="popover" {...props} open={open} onOpenChange={setOpen} />
}

function PopoverTrigger({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" id={React.useContext(TriggerIdContext)} {...props} />
}

function PopoverContent({
  className,
  align = "center",
  sideOffset = 4,
  collisionPadding = 8,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content>) {
  const padding = useSafeAreaPadding(collisionPadding)
  const triggerId = React.useContext(TriggerIdContext)
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        aria-labelledby={props["aria-label"] ? undefined : triggerId}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={padding}
        className={cn(
          "bg-popover text-popover-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 max-h-(--radix-popover-content-available-height) w-72 origin-(--radix-popover-content-transform-origin) overflow-y-auto rounded-md border p-4 shadow-md outline-hidden",
          className
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  )
}

function PopoverAnchor({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-1 text-sm", className)}
      {...props}
    />
  )
}

function PopoverTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return (
    <div
      data-slot="popover-title"
      className={cn("font-medium", className)}
      {...props}
    />
  )
}

function PopoverDescription({
  className,
  ...props
}: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="popover-description"
      className={cn("text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverAnchor,
  PopoverHeader,
  PopoverTitle,
  PopoverDescription,
}
