import * as React from "react"
import ReactDOM from "react-dom"

import { cn } from "@/lib/utils"

// Context Menu Context
interface ContextMenuState {
  open: boolean;
  position: { x: number; y: number } | null;
  setOpen: (open: boolean) => void;
  setPosition: (pos: { x: number; y: number } | null) => void;
}

const ContextMenuStateContext = React.createContext<ContextMenuState>({
  open: false,
  position: null,
  setOpen: () => undefined,
  setPosition: () => undefined,
});

// Helper function to separate trigger from content children
function extractContextMenuChildren(children: React.ReactNode) {
  const result: { trigger: React.ReactNode; content: React.ReactNode[] } = {
    trigger: null,
    content: []
  };

  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return;

    if (child.type === ContextMenuTrigger) {
      result.trigger = child;
    } else if (child.type === ContextMenuContent) {
      result.content.push(child);
    }
  });

  return result;
}

// Main Context Menu Component
interface ContextMenuRootProps {
  children: React.ReactNode;
  /** Вызывается при изменении открытости меню (в т.ч. открытие по ПКМ). */
  onOpenChange?: (open: boolean) => void;
}

export function ContextMenu({ children, onOpenChange }: ContextMenuRootProps) {
  const [open, setOpen] = React.useState(false);
  const [position, setPosition] = React.useState<{ x: number; y: number } | null>(null);

  // Сообщаем наружу об изменении открытости (фича «выделил → ПКМ →
  // Цитировать» читает выделение в этот момент).
  React.useEffect(() => {
    onOpenChange?.(open);
  }, [open, onOpenChange]);

  const { trigger, content } = React.useMemo(
    () => extractContextMenuChildren(children),
    [children]
  );

  // Закрытие всех меню при открытии нового
  React.useEffect(() => {
    const handleCloseAll = () => {
      if (open) {
        setOpen(false);
        setPosition(null);
      }
    };
    window.addEventListener('contextmenu:close-all', handleCloseAll);
    return () => {
      window.removeEventListener('contextmenu:close-all', handleCloseAll);
    };
  }, [open, setOpen, setPosition]);

  return (
    <ContextMenuStateContext.Provider value={{ open, position, setOpen, setPosition }}>
      {trigger}
      {open && position && content.map((child, index) => (
        <ContextMenuContentWrapper key={index} position={position}>
          {child}
        </ContextMenuContentWrapper>
      ))}
    </ContextMenuStateContext.Provider>
  );
}

interface ContextMenuContentWrapperProps {
  children: React.ReactNode;
  position: { x: number; y: number };
}

function ContextMenuContentWrapper({ children, position }: ContextMenuContentWrapperProps) {
  const { setOpen, setPosition } = React.useContext(ContextMenuStateContext);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const isOpening = React.useRef(false); // Начинаем как false
  const [dimensions, setDimensions] = React.useState<{ width: number; height: number } | null>(null);

  // Сбрасываем флаг открытия при каждом рендере компонента
  React.useEffect(() => {
    isOpening.current = true;
    const timer = setTimeout(() => {
      isOpening.current = false;
    }, 0);
    return () => clearTimeout(timer);
  });

  // Измеряем размеры меню после рендера
  React.useEffect(() => {
    if (contentRef.current) {
      const { width, height } = contentRef.current.getBoundingClientRect();
      setDimensions({ width, height });
    }
  }, [children]);

  // Handle click to close - закрываем меню при любом клике (кроме первого после открытия)
  React.useEffect(() => {
    const handleClick = (_e: MouseEvent) => {
      // Игнорируем первый клик после открытия (сам клик, который открыл меню)
      if (isOpening.current) {
        return;
      }
      // Закрываем меню при любом клике
      setOpen(false);
      setPosition(null);
    };

    const handleContextMenu = (_e: MouseEvent) => {
      // Закрываем все меню при новом контекстном клике
      setOpen(false);
      setPosition(null);
    };

    document.addEventListener('click', handleClick);
    document.addEventListener('contextmenu', handleContextMenu);

    return () => {
      document.removeEventListener('click', handleClick);
      document.removeEventListener('contextmenu', handleContextMenu);
    };
  }, [setOpen, setPosition]);

  // Calculate position with smart flipping - меню примыкает к курсору и меняет направление если не хватает места
  const adjustedPosition = React.useMemo(() => {
    // Если размеры еще не измерены, возвращаем исходную позицию
    if (!dimensions) return position;

    const { width, height } = dimensions;
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    const { x, y } = position;

    // Определяем, нужно ли перевернуть направление раскрытия
    // Меню раскрывается вправо-вниз от курсора (курсор - левый верхний угол меню)
    // Если не хватает места справа, открываем слева от курсора (правый край меню у курсора)
    // Если не хватает места снизу, открываем сверху от курсора (нижний край меню у курсора)
    const shouldFlipX = x + width > viewportWidth;
    const shouldFlipY = y + height > viewportHeight;

    // Вычисляем позицию - меню примыкает к курсору без отступа
    let finalX = shouldFlipX ? x - width : x;
    let finalY = shouldFlipY ? y - height : y;

    // Убеждаемся, что не вышли за левую/верхнюю границу
    finalX = Math.max(5, finalX);
    finalY = Math.max(5, finalY);

    return { x: finalX, y: finalY };
  }, [position, dimensions]);

  const menu = (
    <div
      ref={contentRef}
      data-slot="context-menu-content"
      className="fixed z-50 min-w-max animate-in fade-in zoom-in-95"
      style={{
        top: adjustedPosition.y,
        left: adjustedPosition.x,
        transformOrigin: 'top left'
      }}
    >
      {children}
    </div>
  );

  if (typeof document === 'undefined') {
    return null;
  }

  return ReactDOM.createPortal(menu, document.body);
}

interface ContextMenuContentProps {
  children: React.ReactNode;
  className?: string;
}

export function ContextMenuContent({
  children,
  className,
}: ContextMenuContentProps) {
  return (
    <div
      data-slot="context-menu-content-inner"
      className={cn(
        'bg-popover text-popover-foreground animate-in fade-in zoom-in-95 rounded-lg border p-1 shadow-lg',
        className
      )}
    >
      {children}
    </div>
  );
}

interface ContextMenuTriggerProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
}

export function ContextMenuTrigger({
  children,
  className,
  ...props
}: ContextMenuTriggerProps) {
  const { setOpen, setPosition } = React.useContext(ContextMenuStateContext);

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation(); // Останавливаем всплытие, чтобы обработчик на document не сработал
    // Закрыть все другие меню
    window.dispatchEvent(new Event('contextmenu:close-all'));
    setPosition({ x: e.clientX, y: e.clientY });
    setOpen(true);
  };

  return (
    <div
      data-slot="context-menu-trigger"
      className={cn("inline-block w-full", className)}
      {...props}
      onContextMenu={handleContextMenu}
    >
      {children}
    </div>
  );
}

interface ContextMenuItemProps extends React.HTMLAttributes<HTMLDivElement> {
  inset?: boolean;
}

export function ContextMenuItem({
  className,
  inset,
  children,
  ...props
}: ContextMenuItemProps) {
  return (
    <div
      data-slot="context-menu-item"
      className={cn(
        "focus:bg-accent focus:text-accent-foreground relative flex cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none transition-colors hover:bg-accent hover:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        inset && "pl-8",
        className
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export function ContextMenuSeparator({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="context-menu-separator"
      className={cn("bg-border my-1 h-px", className)}
      {...props}
    />
  );
}
