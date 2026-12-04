import type { ReactNode } from "react";
import {
  BarChart3,
  ChevronRight,
  Egg,
  LogOut,
  Settings,
  Skull,
  Sprout,
  Wallet,
  Wheat,
} from "lucide-react";
import { Button, Modal } from "./ui";

interface MoreDestination {
  id: string;
  label: string;
  description: string;
  icon: ReactNode;
}

/**
 * Everything that does not fit in the five bottom-nav slots. Order mirrors
 * the sidebar: daily records first, then population tracking, reports and
 * settings.
 */
const DESTINATIONS: MoreDestination[] = [
  {
    id: "production",
    label: "Production",
    description: "Eggs, milk and daily output",
    icon: <Egg size={19} strokeWidth={1.5} />,
  },
  {
    id: "feeding",
    label: "Feeding",
    description: "Feed usage and costs",
    icon: <Wheat size={19} strokeWidth={1.5} />,
  },
  {
    id: "expenses",
    label: "Income & Expenses",
    description: "Money in and money out",
    icon: <Wallet size={19} strokeWidth={1.5} />,
  },
  {
    id: "survivors",
    label: "Survivor Tracking",
    description: "Animals alive and the population ledger",
    icon: <Sprout size={19} strokeWidth={1.5} />,
  },
  {
    id: "mortality",
    label: "Mortality Monitor",
    description: "Losses and mortality rates",
    icon: <Skull size={19} strokeWidth={1.5} />,
  },
  {
    id: "performance",
    label: "Analytics",
    description: "Profit and loss reports",
    icon: <BarChart3 size={19} strokeWidth={1.5} />,
  },
  {
    id: "admin",
    label: "Settings",
    description: "Farm setup, roles and security",
    icon: <Settings size={19} strokeWidth={1.5} />,
  },
];

interface MoreSheetProps {
  open: boolean;
  onClose: () => void;
  activeView: string;
  onNavigate: (view: string) => void;
  isAdmin: boolean;
  onLogout: () => void;
}

function MoreSheet({ open, onClose, activeView, onNavigate, isAdmin, onLogout }: MoreSheetProps) {
  function handleNavigate(id: string) {
    onNavigate(id);
    onClose();
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="More"
      subtitle="Every other part of the farm, one tap away."
      size="sm"
      className="kf-modal--sheet"
      footer={
        <div className="kf-modal-footer-actions">
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button variant="danger" icon={<LogOut size={16} />} onClick={onLogout}>
            Sign out
          </Button>
        </div>
      }
    >
      <div className="kf-more-sheet-list">
        {DESTINATIONS.filter((destination) => isAdmin || destination.id !== "admin").map((destination) => {
          const isActive = activeView === destination.id;
          return (
            <button
              key={destination.id}
              type="button"
              className={`kf-more-sheet-item${isActive ? " is-active" : ""}`}
              onClick={() => handleNavigate(destination.id)}
              aria-current={isActive ? "page" : undefined}
            >
              <span className="kf-more-sheet-icon" aria-hidden="true">
                {destination.icon}
              </span>
              <span className="kf-more-sheet-copy">
                <strong>{destination.label}</strong>
                <span>{destination.description}</span>
              </span>
              <ChevronRight size={16} className="kf-more-sheet-chevron" aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </Modal>
  );
}

export default MoreSheet;
