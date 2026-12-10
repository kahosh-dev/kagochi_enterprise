import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, MoreHorizontal } from "lucide-react";
import { EmptyState, IconButton } from "./ui";

/* =====================================================
   RESPONSIVE DATA LIST
   Mobile-first generic data list component
   
   - Desktop (>=768px): Renders as a table
   - Mobile (<768px): Renders as cards with smart grouping
   
   Features:
   - Column priority system (primary, secondary, detail)
   - Date grouping with sticky headers
   - Expandable details
   - Action menus
   - Horizontal scrolling support for tables
   - Loading and empty states
   ===================================================== */

export type ColumnPriority = "primary" | "secondary" | "detail";

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  priority: ColumnPriority;
  align?: "left" | "right" | "center";
  nowrap?: boolean;
  hideOnMobile?: boolean;
}

export interface RowAction<T> {
  label: string;
  icon?: ReactNode;
  onClick: (row: T) => void;
  variant?: "default" | "danger";
}

interface ResponsiveDataListProps<T> {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  actions?: RowAction<T>[];
  emptyState?: {
    icon?: ReactNode;
    title: string;
    description?: string;
    action?: ReactNode;
  };
  loading?: boolean;
  mobileBreakpoint?: number;
  groupByDate?: (row: T) => string | null; // Returns date string for grouping (e.g., "Fri, 4 Dec")
  className?: string;
}

export function ResponsiveDataList<T>({
  columns,
  rows,
  rowKey,
  onRowClick,
  actions,
  emptyState,
  loading,
  groupByDate,
  className = "",
}: ResponsiveDataListProps<T>) {
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  const toggleExpanded = (id: string) => {
    const next = new Set(expandedRows);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    setExpandedRows(next);
  };

  if (loading) {
    return (
      <div className="kf-data-list-loading">
        <div className="loading-spinner" />
        <p>Loading records...</p>
      </div>
    );
  }

  if (rows.length === 0 && emptyState) {
    return (
      <EmptyState
        icon={emptyState.icon}
        title={emptyState.title}
        description={emptyState.description}
        action={emptyState.action}
      />
    );
  }

  const primaryCols = columns.filter((c) => c.priority === "primary");
  const secondaryCols = columns.filter((c) => c.priority === "secondary");
  const detailCols = columns.filter((c) => c.priority === "detail");

  // Group rows by date if grouping function is provided
  const groupedRows: Array<{ date: string | null; rows: T[] }> = [];
  if (groupByDate) {
    const groups = new Map<string | null, T[]>();
    rows.forEach((row) => {
      const date = groupByDate(row);
      if (!groups.has(date)) {
        groups.set(date, []);
      }
      groups.get(date)!.push(row);
    });
    groups.forEach((groupRows, date) => {
      groupedRows.push({ date, rows: groupRows });
    });
  } else {
    groupedRows.push({ date: null, rows });
  }

  return (
    <div className={`kf-responsive-data-list ${className}`}>
      {/* Desktop Table View */}
      <div className="kf-data-list-table-wrapper">
        <div className="kf-data-list-table-scroll">
          <table className="kf-data-table">
            <thead>
              <tr>
                {columns.filter(c => !c.hideOnMobile).map((col) => (
                  <th
                    key={col.key}
                    className={`kf-data-th kf-data-th--${col.align || "left"}`}
                  >
                    {col.header}
                  </th>
                ))}
                {actions && actions.length > 0 && (
                  <th className="kf-data-th kf-data-th--actions">Actions</th>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const id = rowKey(row);
                return (
                  <tr
                    key={id}
                    className={onRowClick ? "kf-data-row--clickable" : ""}
                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                  >
                    {columns.filter(c => !c.hideOnMobile).map((col) => (
                      <td
                        key={col.key}
                        className={`kf-data-td kf-data-td--${col.align || "left"}${
                          col.nowrap ? " kf-data-td--nowrap" : ""
                        }`}
                      >
                        {col.render(row)}
                      </td>
                    ))}
                    {actions && actions.length > 0 && (
                      <td className="kf-data-td kf-data-td--actions" onClick={(e) => e.stopPropagation()}>
                        <div className="kf-data-actions">
                          {actions.map((action, idx) => (
                            <IconButton
                              key={idx}
                              icon={action.icon}
                              label={action.label}
                              onClick={() => action.onClick(row)}
                              variant={action.variant === "danger" ? "danger" : "ghost"}
                              size="sm"
                            />
                          ))}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Mobile Card View */}
      <div className="kf-data-list-mobile">
        {groupedRows.map((group, groupIdx) => (
          <div key={groupIdx} className="kf-data-group">
            {group.date && (
              <div className="kf-data-group-header">{group.date}</div>
            )}
            <div className="kf-data-cards">
              {group.rows.map((row) => {
                const id = rowKey(row);
                const isExpanded = expandedRows.has(id);
                const hasDetails = detailCols.length > 0;
                const menuOpen = openMenuId === id;

                return (
                  <div
                    key={id}
                    className={`kf-data-card${onRowClick ? " kf-data-card--clickable" : ""}`}
                  >
                    {/* Primary content - always visible */}
                    <div
                      className="kf-data-card-primary"
                      onClick={onRowClick ? () => onRowClick(row) : undefined}
                    >
                      {primaryCols.map((col) => (
                        <div
                          key={col.key}
                          className={`kf-data-card-col kf-data-card-col--${col.key}`}
                        >
                          {col.render(row)}
                        </div>
                      ))}
                    </div>

                    {/* Secondary content - visible as chips/inline */}
                    {secondaryCols.length > 0 && (
                      <div className="kf-data-card-secondary">
                        {secondaryCols.map((col) => (
                          <div key={col.key} className="kf-data-card-secondary-item">
                            <span className="kf-data-card-secondary-label">
                              {col.header}:
                            </span>{" "}
                            <span className="kf-data-card-secondary-value">
                              {col.render(row)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Detail content - collapsible */}
                    {hasDetails && (
                      <>
                        {isExpanded && (
                          <div className="kf-data-card-details">
                            {detailCols.map((col) => (
                              <div key={col.key} className="kf-data-card-detail-row">
                                <span className="kf-data-card-detail-label">
                                  {col.header}
                                </span>
                                <span className="kf-data-card-detail-value">
                                  {col.render(row)}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                        <button
                          type="button"
                          className="kf-data-card-toggle"
                          onClick={() => toggleExpanded(id)}
                        >
                          {isExpanded ? (
                            <>
                              <ChevronUp size={16} /> Hide details
                            </>
                          ) : (
                            <>
                              <ChevronDown size={16} /> Show more
                            </>
                          )}
                        </button>
                      </>
                    )}

                    {/* Actions */}
                    {actions && actions.length > 0 && (
                      <div className="kf-data-card-actions">
                        {actions.length === 1 ? (
                          <button
                            type="button"
                            className="kf-data-card-action-btn kf-data-card-action-btn--primary"
                            onClick={() => actions[0].onClick(row)}
                          >
                            {actions[0].icon && (
                              <span className="kf-data-card-action-icon">
                                {actions[0].icon}
                              </span>
                            )}
                            {actions[0].label}
                          </button>
                        ) : actions.length === 2 ? (
                          <>
                            <button
                              type="button"
                              className="kf-data-card-action-btn kf-data-card-action-btn--primary"
                              onClick={() => actions[0].onClick(row)}
                            >
                              {actions[0].icon && (
                                <span className="kf-data-card-action-icon">
                                  {actions[0].icon}
                                </span>
                              )}
                              {actions[0].label}
                            </button>
                            <button
                              type="button"
                              className="kf-data-card-action-btn kf-data-card-action-btn--secondary"
                              onClick={() => actions[1].onClick(row)}
                            >
                              {actions[1].icon && (
                                <span className="kf-data-card-action-icon">
                                  {actions[1].icon}
                                </span>
                              )}
                              {actions[1].label}
                            </button>
                          </>
                        ) : (
                          <div className="kf-data-card-action-menu">
                            <button
                              type="button"
                              className="kf-data-card-menu-trigger"
                              onClick={() => setOpenMenuId(menuOpen ? null : id)}
                            >
                              <MoreHorizontal size={20} />
                              Actions
                            </button>
                            {menuOpen && (
                              <>
                                <div
                                  className="kf-data-card-menu-overlay"
                                  onClick={() => setOpenMenuId(null)}
                                />
                                <div className="kf-data-card-menu-dropdown">
                                  {actions.map((action, idx) => (
                                    <button
                                      key={idx}
                                      type="button"
                                      className={`kf-data-card-menu-item${
                                        action.variant === "danger"
                                          ? " kf-data-card-menu-item--danger"
                                          : ""
                                      }`}
                                      onClick={() => {
                                        action.onClick(row);
                                        setOpenMenuId(null);
                                      }}
                                    >
                                      {action.icon && (
                                        <span className="kf-data-card-menu-icon">
                                          {action.icon}
                                        </span>
                                      )}
                                      {action.label}
                                    </button>
                                  ))}
                                </div>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
