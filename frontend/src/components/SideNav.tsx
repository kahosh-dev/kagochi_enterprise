import { useEffect, useRef, type ReactNode } from "react";
import {
  LayoutDashboard,
  BrainCircuit,
  LogOut,
  X,
  Leaf,
  ShieldCheck,
} from "lucide-react";
import { createPortal } from "react-dom";
import { DRAWER_QUERY, useMediaQuery } from "../utils/useMediaQuery";

interface SideNavProps {
  isOpen: boolean;
  onClose: () => void;
  activeView: string;
  onNavigate: (view: string) => void;
  isAdmin: boolean;
  userName: string;
  userEmail?: string;
  onLogout: () => void;
}

interface NavItem {
  id: string;
  label: string;
  description: string;
  image?: string;
  icon?: ReactNode;
}

interface NavSection {
  label: string;
  items: NavItem[];
}

const NAV_SECTIONS: NavSection[] = [
  {
    label: "Overview",
    items: [
      { id: "home", label: "Home", description: "Your farm at a glance", icon: <LayoutDashboard size={19} strokeWidth={1.5} /> },
    ],
  },
  {
    label: "My Animals",
    items: [
      { id: "poultry", label: "Poultry Management ", description: "Chicks, broilers & layers", image: "/images/farm/chicken.webp" },
      { id: "livestock", label: "Livestock Management", description: "Calves, heifers & cows", image: "/images/farm/cow.webp" },
      { id: "survivors", label: "Survivor Tracking", description: "Population ledger", image: "/images/farm/chick.webp" },
      { id: "mortality", label: "Mortality Monitor", description: "Losses & mortality rates", image: "/images/farm/operating-loss.webp" },
    ],
  },
  {
    label: "Daily Records",
    items: [
      { id: "production", label: "Production Records", description: "Daily production logs", image: "/images/farm/eggs.webp" },
      { id: "feeding", label: "Feeding Management", description: "Feed usage & costs", image: "/images/farm/animal-feed.webp" },
      { id: "expenses", label: "Expenses Tracking", description: "Income & expenses", image: "/images/farm/farm-income.webp" },
    ],
  },
  {
    label: "Animal Health",
    items: [
      { id: "vaccinations", label: "Vaccinations", description: "Schedules & reminders", image: "/images/farm/vaccination.webp" },
    ],
  },
  {
    label: "Reports & AI",
    items: [
      { id: "performance", label: "Performance Analytics", description: "Profit & loss reports", image: "/images/farm/farm-income.webp" },
      { id: "advisor", label: "AI Farm Advisor", description: "AI advice for your farm", icon: <BrainCircuit size={19} strokeWidth={1.5} /> },
    ],
  },
  {
    label: "Administration",
    items: [
      { id: "admin", label: "Administration", description: "Farm setup, roles & security", icon: <ShieldCheck size={19} strokeWidth={1.5} /> },
    ],
  },
];

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

export default function SideNav({
  isOpen,
  onClose,
  activeView,
  onNavigate,
  isAdmin,
  userName,
  userEmail,
  onLogout,
}: SideNavProps) {
  const isDrawer = useMediaQuery(DRAWER_QUERY);
  const drawerOpen = isDrawer && isOpen;
  const asideRef = useRef<HTMLElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);

  // Keep the latest onClose reachable from the long-lived key handlers
  // without re-registering them on every render.
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Growing the viewport past the drawer breakpoint restores the permanent
  // column, so the drawer state must not stay "open" behind it.
  useEffect(() => {
    if (!isDrawer && isOpen) onCloseRef.current();
  }, [isDrawer, isOpen]);

  // While the drawer covers the page: Escape closes it, Tab stays inside it,
  // the page behind cannot scroll, and focus returns to the trigger on close.
  useEffect(() => {
    if (!drawerOpen) return;

    const node = asideRef.current;
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    closeButtonRef.current?.focus({ preventScroll: true });
    document.body.classList.add("kf-drawer-lock");

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== "Tab" || !node) return;

      const focusable = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (element) => element.offsetParent !== null
      );
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!node.contains(document.activeElement) || (event.shiftKey && document.activeElement === first)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.classList.remove("kf-drawer-lock");
      restoreFocusRef.current?.focus?.({ preventScroll: true });
      restoreFocusRef.current = null;
    };
  }, [drawerOpen]);

  function handleNavigate(id: string) {
    onNavigate(id);
    onClose();
  }

  return createPortal(
    <>
      <div
        className={`kf-sidebar-backdrop${drawerOpen ? " is-visible" : ""}`}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        id="kf-side-nav"
        ref={asideRef}
        className={`kf-sidebar${isOpen ? " is-open" : ""}`}
        role={isDrawer ? "dialog" : undefined}
        aria-modal={drawerOpen ? true : undefined}
        aria-label="Main navigation"
        aria-hidden={isDrawer && !isOpen ? true : undefined}
        inert={isDrawer && !isOpen ? true : undefined}
      >
        <div className="kf-sidebar-head">
          <div className="kf-sidebar-brand">
            <div className="kf-logo-mark">
              <Leaf size={21} strokeWidth={2.2} />
            </div>
            <div>
              <strong>Kagochi Farm</strong>
              <span>Enterprise System</span>
            </div>
          </div>
          <button type="button" ref={closeButtonRef} className="kf-sidebar-close" onClick={onClose} aria-label="Close menu">
            <X size={18} />
          </button>
        </div>

        <nav className="kf-sidebar-scroll" aria-label="Farm navigation">
          {NAV_SECTIONS.filter((section) => isAdmin || section.label !== "Administration").map((section) => (
            <div key={section.label} className="kf-sidebar-section">
              <p className="kf-sidebar-label">{section.label}</p>
              {section.items.map((item) => {
                const isActive = activeView === item.id;
                return (
                  <button
                    key={item.id}
                    className={`kf-nav-item${isActive ? " is-active" : ""}`}
                    onClick={() => handleNavigate(item.id)}
                    aria-current={isActive ? "page" : undefined}
                  >
                    {item.image ? (
                      <span className="kf-nav-icon kf-nav-icon--farm">
                        <img src={item.image} alt="" className="kf-nav-farm-img" loading="lazy" />
                      </span>
                    ) : (
                      <span className="kf-nav-icon">{item.icon}</span>
                    )}
                    <span className="kf-nav-copy">
                      <strong>{item.label}</strong>
                      <span>{item.description}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="kf-sidebar-foot">
          <div className="kf-sidebar-user">
            <span className="kf-avatar" aria-hidden="true">{initials(userName)}</span>
            <div className="kf-sidebar-user-copy">
              <strong>{userName}</strong>
              {userEmail && <span>{userEmail}</span>}
            </div>
          </div>
          <button className="kf-signout" onClick={onLogout}>
            <LogOut size={16} />
            <span>Sign Out</span>
          </button>
          <p className="kf-sidebar-version">Kagochi Farm Enterprise v2.0</p>
        </div>
      </aside>
    </>,
    document.body
  );
}
