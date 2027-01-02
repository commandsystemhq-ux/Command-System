import * as DialogPrimitive from '@radix-ui/react-dialog'
import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu'
import * as PopoverPrimitive from '@radix-ui/react-popover'
import * as TabsPrimitive from '@radix-ui/react-tabs'
import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import { forwardRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import {
  Inbox,
  LoaderCircle,
  Search,
  type LucideIcon,
} from 'lucide-react'
import './ui.css'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  loading?: boolean
}

export function Button({
  variant = 'secondary',
  loading = false,
  disabled,
  className = '',
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      dir="rtl"
      className={`ui-button ui-button-${variant}${loading ? ' ui-button-loading' : ''}${className ? ` ${className}` : ''}`}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {loading && <LoaderCircle size={16} strokeWidth={1.75} aria-hidden="true" />}
      {children}
    </button>
  )
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: LucideIcon
  label: string
  active?: boolean
  loading?: boolean
}

export function IconButton({
  icon: Icon,
  label,
  active = false,
  loading = false,
  disabled,
  className = '',
  ...props
}: IconButtonProps) {
  return (
    <TooltipPrimitive.Provider>
      <TooltipPrimitive.Root>
        <TooltipPrimitive.Trigger asChild>
          <button
            {...props}
            type={props.type ?? 'button'}
            dir="rtl"
            aria-label={label}
            title={label}
            aria-busy={loading || undefined}
            data-active={active || undefined}
            className={`ui-icon-button${className ? ` ${className}` : ''}`}
            disabled={disabled || loading}
          >
            {loading
              ? <LoaderCircle size={16} strokeWidth={1.75} aria-hidden="true" />
              : <Icon size={16} strokeWidth={1.75} aria-hidden="true" />}
          </button>
        </TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content className="ui-tooltip-content" side="top" sideOffset={4} dir="rtl">
            {label}
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  )
}

export interface ToolbarButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: LucideIcon
  label: string
  active?: boolean
  count?: number
  trailing?: ReactNode
  loading?: boolean
}

export function ToolbarButton({
  icon: Icon,
  label,
  active = false,
  count,
  trailing,
  loading = false,
  disabled,
  className = '',
  ...props
}: ToolbarButtonProps) {
  return (
    <button
      {...props}
      type={props.type ?? 'button'}
      dir="rtl"
      aria-label={label}
      aria-pressed={active}
      aria-busy={loading || undefined}
      data-active={active || undefined}
      className={`ui-toolbar-button${className ? ` ${className}` : ''}`}
      disabled={disabled || loading}
    >
      {loading
        ? <LoaderCircle size={16} strokeWidth={1.75} aria-hidden="true" />
        : <Icon size={16} strokeWidth={1.75} aria-hidden="true" />}
      <span className="ui-toolbar-label">{label}</span>
      {count !== undefined && <span className="ui-toolbar-count">{count}</span>}
      {trailing}
    </button>
  )
}

export interface SearchInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: string
  loading?: boolean
}

export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput({
  label,
  loading = false,
  disabled,
  className = '',
  ...props
}, ref) {
  return (
    <label className={`ui-search${disabled || loading ? ' ui-search-disabled' : ''}${className ? ` ${className}` : ''}`} dir="rtl">
      {loading
        ? <LoaderCircle size={16} strokeWidth={1.75} aria-hidden="true" />
        : <Search size={16} strokeWidth={1.75} aria-hidden="true" />}
      <span className="ui-sr-only">{label}</span>
      <input {...props} ref={ref} type="search" aria-label={label} disabled={disabled || loading} aria-busy={loading || undefined} />
    </label>
  )
})

export function Popover({
  trigger,
  children,
  className = '',
  ariaLabel,
  open,
  onOpenChange,
  side = 'bottom',
  align = 'start',
  sideOffset = 4,
  collisionPadding = 8,
  collisionBoundary,
}: {
  trigger: ReactNode
  children: ReactNode
  className?: string
  ariaLabel?: string
  open?: boolean
  onOpenChange?: (open: boolean) => void
  side?: 'top' | 'right' | 'bottom' | 'left'
  align?: 'start' | 'center' | 'end'
  sideOffset?: number
  collisionPadding?: number
  collisionBoundary?: Element | Element[]
}) {
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <PopoverPrimitive.Trigger asChild>{trigger}</PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          className={`ui-popover-content${className ? ` ${className}` : ''}`}
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={collisionPadding}
          collisionBoundary={collisionBoundary}
          avoidCollisions
          dir="rtl"
          aria-label={ariaLabel}
        >
          {children}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}

export interface MenuItem {
  label: string
  onSelect?: () => void
  disabled?: boolean
}

export function Menu({
  trigger,
  items,
}: {
  trigger: ReactNode
  items: readonly MenuItem[]
}) {
  return (
    <DropdownMenuPrimitive.Root dir="rtl">
      <DropdownMenuPrimitive.Trigger asChild>{trigger}</DropdownMenuPrimitive.Trigger>
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content className="ui-menu-content" sideOffset={4} style={{ direction: 'rtl' }}>
          {items.map((item) => (
            <DropdownMenuPrimitive.Item
              key={item.label}
              className="ui-menu-item"
              disabled={item.disabled}
              onSelect={item.onSelect}
            >
              {item.label}
            </DropdownMenuPrimitive.Item>
          ))}
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  )
}

export function Dialog({
  trigger,
  title,
  description,
  children,
  open,
  onOpenChange,
  className = '',
  showCloseButton = true,
}: {
  trigger?: ReactNode
  title: string
  description?: string
  children?: ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
  showCloseButton?: boolean
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>}
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="ui-dialog-overlay" />
        <DialogPrimitive.Content className={`ui-dialog-content${className ? ` ${className}` : ''}`} dir="rtl">
          <DialogPrimitive.Title asChild><h2>{title}</h2></DialogPrimitive.Title>
          {description && <DialogPrimitive.Description asChild><p>{description}</p></DialogPrimitive.Description>}
          {children}
          {showCloseButton && <DialogPrimitive.Close asChild>
            <Button variant="ghost">إغلاق</Button>
          </DialogPrimitive.Close>}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

export interface TabItem {
  value: string
  label: string
  content: ReactNode
}

export function Tabs({
  items,
  defaultValue,
  value,
  onValueChange,
  listOnly = false,
  ariaLabel = 'أقسام المعاينة',
}: {
  items: readonly TabItem[]
  defaultValue?: string
  value?: string
  onValueChange?: (value: string) => void
  listOnly?: boolean
  ariaLabel?: string
}) {
  return (
    <TabsPrimitive.Root dir="rtl" defaultValue={defaultValue ?? items[0]?.value} value={value} onValueChange={onValueChange}>
      <TabsPrimitive.List className="ui-tabs-list" aria-label={ariaLabel}>
        {items.map((item) => (
          <TabsPrimitive.Trigger className="ui-tabs-trigger" key={item.value} value={item.value}>
            {item.label}
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
      {!listOnly && items.map((item) => (
        <TabsPrimitive.Content key={item.value} value={item.value} dir="rtl">{item.content}</TabsPrimitive.Content>
      ))}
    </TabsPrimitive.Root>
  )
}

export function EmptyState({
  title,
  description,
  action,
  icon: Icon = Inbox,
}: {
  title: string
  description: string
  action?: ReactNode
  icon?: LucideIcon
}) {
  return (
    <section className="ui-empty-state" dir="rtl">
      <Icon className="ui-empty-state-icon" size={16} strokeWidth={1.75} aria-hidden="true" />
      <h3>{title}</h3>
      <p>{description}</p>
      {action}
    </section>
  )
}
