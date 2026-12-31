"use client"

import * as React from "react"
import { Drawer as DrawerPrimitive } from "vaul"

import { cn } from "@/lib/utils"
import { useBackClosableOpen } from "@/lib/overlay-history"
import { useFocusReturn } from "@/lib/focus-return"
import { followKeyboard, formRoomTooShort, inSafariTab, isIOS, keepIosFromScrolling, opensKeyboard, revealFocusedField, safariBarOverKeyboard } from "@/lib/keyboard-fit"

function Drawer({
  open: openProp,
  defaultOpen,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Root>) {
  // Back closes the drawer first (see overlay-history).
  const [open, setOpen] = useBackClosableOpen(openProp, defaultOpen, onOpenChange)
  // vaul's iOS scroll lock scrolls the page to the top while a drawer is open
  // and back to where it was on every press inside it. iOS drops a tap whose
  // page scrolls under the finger, so from a scrolled page links and buttons in
  // a drawer did nothing. The dialog under vaul already locks the page scroll.
  // (vaul's flag is inverted: false turns its scroll lock off.)
  //
  // vaul's own keyboard handling is off too: it guesses whether the keyboard
  // is open by flipping a flag on each large viewport change and remembers the
  // drawer's first height for good, so a form whose next step appears while
  // the keyboard is up was left lifted by the keyboard's height, cut to the
  // old step's height. DrawerContent places itself from the viewport instead.
  return (
    <DrawerPrimitive.Root
      data-slot="drawer"
      disablePreventScroll={false}
      repositionInputs={false}
      {...props}
      open={open}
      onOpenChange={setOpen}
    />
  )
}

/**
 * Keeps a bottom drawer above the on-screen keyboard and below the top of the
 * screen: at `bottom: 0` the keyboard would cover it (see keyboard-fit).
 */
function fitAboveKeyboard(node: HTMLElement): () => void {
  return followKeyboard(node, (covered, viewport) => {
    if (node.getAttribute("data-vaul-drawer-direction") !== "bottom") return
    const tab = inSafariTab()
    // In a Safari tab the visible part is shorter than the layout viewport
    // with no keyboard up too, by Safari's own bars. Lifted by that, a sheet
    // that hugs its rows (More) was capped to about four of them on an iPhone
    // SE, with vaul's ::after filling the space below it. Only a focused
    // field brings the keyboard up.
    if (!covered || (tab && !opensKeyboard(document.activeElement))) {
      node.style.removeProperty("bottom")
      node.style.removeProperty("max-height")
      node.style.removeProperty("padding-bottom")
      node.removeAttribute("data-scroll-together")
      return
    }
    node.style.bottom = `${covered}px`
    node.style.maxHeight = `calc(${viewport.height}px - max(env(safe-area-inset-top), 0.75rem))`
    // The keyboard covers the home indicator the padding keeps clear of. In a
    // Safari tab, Safari's floating address bar sits over the bottom of what
    // is left, and a tap there goes to Safari, so keep the sheet's content
    // above it. An iPhone SE hides its toolbar instead: kept for it, that room
    // was a blank band between the sheet's content and the keyboard.
    node.style.paddingBottom = safariBarOverKeyboard() ? "3.75rem" : "0px"
    // That leaves a form's body too short to show more than the field being
    // typed in, and Safari's ⌄ / ⌃ keyboard arrows skip a field whose centre
    // isn't on screen (WebKit hit-tests it), so a `scrollTogether` sheet's
    // header, fields and buttons scroll as one instead (globals.css). The
    // Home Screen app has no address bar, so there only a short phone needs
    // it: an iPhone SE left the body 84 px between the pinned header and
    // buttons, less than a field and the centres of the fields either side.
    const scroll = node.querySelector<HTMLElement>(':scope > [data-slot="drawer-scroll"]')
    const short = isIOS() && scroll !== null && formRoomTooShort(scroll)
    const was = node.hasAttribute("data-scroll-together")
    const together = node.toggleAttribute("data-scroll-together", tab || (short ?? was))
    // A switch also changes which box scrolls; followKeyboard reveals the
    // field only when the keyboard opens or changes size, and a switch made
    // later (once a field's focus lift is over) would leave it where it was.
    if (together !== was && node.contains(document.activeElement)) revealFocusedField(node)
  })
}

function DrawerTrigger({
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Trigger>) {
  return <DrawerPrimitive.Trigger data-slot="drawer-trigger" {...props} />
}

function DrawerPortal({
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Portal>) {
  return <DrawerPrimitive.Portal data-slot="drawer-portal" {...props} />
}

function DrawerClose({
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Close>) {
  return <DrawerPrimitive.Close data-slot="drawer-close" {...props} />
}

function DrawerOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Overlay>) {
  return (
    <DrawerPrimitive.Overlay
      data-slot="drawer-overlay"
      className={cn(
        "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-background/80",
        className
      )}
      {...props}
    />
  )
}

function DrawerContent({
  className,
  children,
  size = "full",
  scrollTogether = false,
  onOpenAutoFocus,
  onCloseAutoFocus,
  ref,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Content> & {
  /** "content": a bottom drawer only as tall as what it holds (up to 90dvh),
   *  for short forms and confirmations. "full" (default) is a fixed 90dvh
   *  panel whose body fills it with `flex-1 min-h-0` and scrolls. */
  size?: "full" | "content"
  /** For a sheet holding a form: with the keyboard up in a Safari tab, or in
   *  the iOS Home Screen app when its form has too little room, its header,
   *  fields and buttons scroll together (see fitAboveKeyboard). */
  scrollTogether?: boolean
}) {
  // Stopped on the null call, not through a returned cleanup: vaul composes
  // refs without passing a ref's cleanup on, so React detaches this one with
  // ref(null), and a cleanup returned here never ran (every drawer opened
  // left its keyboard listeners and measuring box behind).
  const stopRef = React.useRef<(() => void) | null>(null)
  const { track, handBack } = useFocusReturn(onCloseAutoFocus)
  const contentRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      stopRef.current?.()
      stopRef.current = null
      track(node)
      if (typeof ref === "function") ref(node)
      else if (ref) ref.current = node
      if (!node) return
      const stopFitting = fitAboveKeyboard(node)
      const stopGuarding = keepIosFromScrolling(node)
      stopRef.current = () => {
        stopFitting()
        stopGuarding()
      }
    },
    [ref, track]
  )

  return (
    <DrawerPortal data-slot="drawer-portal">
      <DrawerOverlay />
      <DrawerPrimitive.Content
        data-slot="drawer-content"
        className={cn(
          "group/drawer-content bg-background fixed z-50 flex h-auto flex-col outline-none",
          // Same reasoning as the sheet: a drawer sits on a viewport edge, and
          // under `viewport-fit=cover` those edges are behind the phone's
          // status bar, Dynamic Island or home indicator. Zero everywhere a
          // device has no inset, so desktop and browser tabs are unchanged.
          "data-[vaul-drawer-direction=top]:inset-x-0 data-[vaul-drawer-direction=top]:top-0 data-[vaul-drawer-direction=top]:mb-24 data-[vaul-drawer-direction=top]:max-h-[80dvh] data-[vaul-drawer-direction=top]:rounded-b-lg data-[vaul-drawer-direction=top]:border-b data-[vaul-drawer-direction=top]:pt-[env(safe-area-inset-top)]",
          "data-[vaul-drawer-direction=bottom]:inset-x-0 data-[vaul-drawer-direction=bottom]:bottom-0 data-[vaul-drawer-direction=bottom]:mt-24 data-[vaul-drawer-direction=bottom]:h-[90dvh] data-[vaul-drawer-direction=bottom]:max-h-[90dvh] data-[vaul-drawer-direction=bottom]:rounded-t-lg data-[vaul-drawer-direction=bottom]:border-t data-[vaul-drawer-direction=bottom]:pb-[env(safe-area-inset-bottom)]",
          "data-[vaul-drawer-direction=right]:inset-y-0 data-[vaul-drawer-direction=right]:right-0 data-[vaul-drawer-direction=right]:w-3/4 data-[vaul-drawer-direction=right]:border-l data-[vaul-drawer-direction=right]:pt-[env(safe-area-inset-top)] data-[vaul-drawer-direction=right]:pb-[env(safe-area-inset-bottom)] data-[vaul-drawer-direction=right]:sm:max-w-sm",
          "data-[vaul-drawer-direction=left]:inset-y-0 data-[vaul-drawer-direction=left]:left-0 data-[vaul-drawer-direction=left]:w-3/4 data-[vaul-drawer-direction=left]:border-r data-[vaul-drawer-direction=left]:pt-[env(safe-area-inset-top)] data-[vaul-drawer-direction=left]:pb-[env(safe-area-inset-bottom)] data-[vaul-drawer-direction=left]:sm:max-w-sm",
          size === "content" && "data-[vaul-drawer-direction=bottom]:h-auto",
          className
        )}
        ref={contentRef}
        // vaul leaves focus on the page behind the sheet, so a screen reader
        // never heard it open and Tab walked the covered page. The sheet itself
        // takes it: on its first field a phone's keyboard would come up.
        onOpenAutoFocus={(event) => {
          onOpenAutoFocus?.(event)
          if (!event.defaultPrevented) (event.currentTarget as HTMLElement).focus({ preventScroll: true })
        }}
        onCloseAutoFocus={handBack}
        {...props}
      >
        <div className="bg-muted mx-auto mt-4 hidden h-2 w-[100px] shrink-0 rounded-full group-data-[vaul-drawer-direction=bottom]/drawer-content:block" />
        {scrollTogether ? (
          // The box that scrolls when they scroll together (globals.css), not the sheet
          // itself: vaul gives the sheet touch-action: none, so a finger
          // couldn't scroll it, and a ::after that runs on below it, which
          // inside the scroll added blank space and rode up over the buttons.
          <div data-slot="drawer-scroll" className="flex min-h-0 flex-1 flex-col">
            {children}
          </div>
        ) : (
          children
        )}
      </DrawerPrimitive.Content>
    </DrawerPortal>
  )
}

function DrawerHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="drawer-header"
      className={cn(
        "flex flex-col gap-0.5 p-4 group-data-[vaul-drawer-direction=bottom]/drawer-content:text-center group-data-[vaul-drawer-direction=top]/drawer-content:text-center md:gap-1.5 md:text-left",
        className
      )}
      {...props}
    />
  )
}

function DrawerFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="drawer-footer"
      className={cn("mt-auto flex flex-col gap-2 p-4", className)}
      {...props}
    />
  )
}

function DrawerTitle({
  className,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Title>) {
  return (
    <DrawerPrimitive.Title
      data-slot="drawer-title"
      // A long release or file name must wrap rather than run past a phone's
      // edge, even inside a flex row.
      className={cn("text-foreground min-w-0 font-semibold [overflow-wrap:anywhere]", className)}
      {...props}
    />
  )
}

function DrawerDescription({
  className,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Description>) {
  return (
    <DrawerPrimitive.Description
      data-slot="drawer-description"
      className={cn("text-muted-foreground min-w-0 text-sm [overflow-wrap:anywhere]", className)}
      {...props}
    />
  )
}

export {
  Drawer,
  DrawerPortal,
  DrawerOverlay,
  DrawerTrigger,
  DrawerClose,
  DrawerContent,
  DrawerHeader,
  DrawerFooter,
  DrawerTitle,
  DrawerDescription,
}
