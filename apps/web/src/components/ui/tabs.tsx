"use client"

import { useCallback, type Ref, type RefObject } from "react"
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"
import { useActiveTabInView } from "@/hooks/use-active-tab-in-view"

function Tabs({
  className,
  orientation = "horizontal",
  ...props
}: TabsPrimitive.Root.Props) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation={orientation}
      className={cn(
        "group/tabs flex gap-2 data-horizontal:flex-col",
        className
      )}
      {...props}
    />
  )
}

const tabsListVariants = cva(
  "group/tabs-list items-center justify-center rounded-lg p-[3px] text-muted-foreground group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col data-[variant=line]:rounded-none max-sm:flex-nowrap max-sm:justify-start max-sm:overflow-x-auto max-sm:[scrollbar-width:none] max-sm:[&::-webkit-scrollbar]:hidden",
  {
    variants: {
      variant: {
        default: "bg-muted",
        line: "gap-1 bg-transparent pb-1.5",
      },
      layout: {
        compact: "inline-flex w-fit overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-sm:max-w-full group-data-horizontal/tabs:h-10 max-sm:group-data-horizontal/tabs:h-auto",
        wrap: "flex flex-wrap w-full h-auto overflow-visible gap-1 py-1",
      },
    },
    defaultVariants: {
      variant: "default",
      layout: "compact",
    },
  }
)

/** Gán phần tử cho ref của nơi gọi (hàm hoặc object); trả hàm dọn nếu callback ref trả về. */
function setRef<T>(ref: Ref<T> | undefined, value: T | null): void | (() => void) {
  if (typeof ref === "function") return ref(value) as void | (() => void)
  if (ref) (ref as RefObject<T | null>).current = value
}

function TabsList({
  className,
  variant = "default",
  layout = "compact",
  ref: outerRef,
  ...props
}: TabsPrimitive.List.Props & VariantProps<typeof tabsListVariants>) {
  // Dải tab cuộn ngang trên điện thoại ⇒ tab đang chọn tự cuộn vào tầm nhìn. Gộp với ref của nơi gọi (nếu có).
  const inView = useActiveTabInView<HTMLDivElement>()
  const ref = useCallback(
    (el: HTMLDivElement | null) => {
      inView(el)
      const cleanup = setRef(outerRef, el)
      // React 19: callback ref trả hàm dọn ⇒ React gọi hàm này thay vì gọi lại với null.
      return () => {
        inView(null)
        if (typeof cleanup === "function") cleanup()
        else setRef(outerRef, null)
      }
    },
    [inView, outerRef],
  )
  return (
    <TabsPrimitive.List
      ref={ref}
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(tabsListVariants({ variant, layout }), className)}
      {...props}
    />
  )
}

/**
 * Nút tab cao ~36 px trong khay 40 px (mật độ thiết kế Ánh xanh). Vùng chạm mở rộng bằng `::before` (không đổi hình):
 * chuột ±2 px ⇒ đủ khay 40 px (chốt vùng chạm desktop ≥ 40 px, không lấn ra ngoài khay), cảm ứng ±8 px.
 */
function TabsTrigger({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      className={cn(
        "relative inline-flex h-[calc(100%-1px)] flex-1 max-sm:min-h-11 pointer-coarse:sm:group-data-horizontal/tabs:before:absolute pointer-coarse:sm:group-data-horizontal/tabs:before:inset-x-0 pointer-coarse:sm:group-data-horizontal/tabs:before:-inset-y-2 pointer-coarse:sm:group-data-horizontal/tabs:before:content-[''] pointer-fine:sm:group-data-horizontal/tabs:before:absolute pointer-fine:sm:group-data-horizontal/tabs:before:inset-x-0 pointer-fine:sm:group-data-horizontal/tabs:before:-inset-y-0.5 pointer-fine:sm:group-data-horizontal/tabs:before:content-[''] max-sm:flex-none max-sm:shrink-0 items-center justify-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-sm font-medium whitespace-nowrap text-foreground/60 transition-all group-data-vertical/tabs:w-full group-data-vertical/tabs:justify-start hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 dark:text-muted-foreground dark:hover:text-foreground group-data-[variant=default]/tabs-list:data-active:shadow-sm group-data-[variant=line]/tabs-list:data-active:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        "group-data-[variant=line]/tabs-list:bg-transparent group-data-[variant=line]/tabs-list:data-active:bg-transparent dark:group-data-[variant=line]/tabs-list:data-active:border-transparent dark:group-data-[variant=line]/tabs-list:data-active:bg-transparent",
        "data-active:bg-background data-active:text-foreground dark:data-active:border-input dark:data-active:bg-input/30 dark:data-active:text-foreground",
        "after:absolute after:bg-foreground after:opacity-0 after:transition-opacity group-data-horizontal/tabs:after:inset-x-0 group-data-horizontal/tabs:after:bottom-[-5px] group-data-horizontal/tabs:after:h-0.5 group-data-vertical/tabs:after:inset-y-0 group-data-vertical/tabs:after:-right-1 group-data-vertical/tabs:after:w-0.5 group-data-[variant=line]/tabs-list:data-active:after:opacity-100",
        className
      )}
      {...props}
    />
  )
}

function TabsContent({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn("flex-1 text-sm outline-none", className)}
      {...props}
    />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants }
