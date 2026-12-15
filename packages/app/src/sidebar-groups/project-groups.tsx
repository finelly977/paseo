import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from "react";
import {
  View,
  Text,
  Pressable,
  type PressableStateCallbackType,
  type ViewStyle,
} from "react-native";
import { ChevronRight, GripVertical, MoreHorizontal } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { GestureType } from "react-native-gesture-handler";
import { DraggableList, type DraggableRenderItemInfo } from "@/components/draggable-list";
import { DisclosureChevron, DisclosureContent } from "@/components/ui/disclosure";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSidebarRowHover } from "@/components/sidebar/use-sidebar-row-hover";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isNative, isWeb } from "@/constants/platform";
import { useToast } from "@/contexts/toast-context";
import type { SidebarProjectEntry } from "@/hooks/use-sidebar-workspaces-list";
import { confirmDialog } from "@/utils/confirm-dialog";
import type { Theme } from "@/styles/theme";
import { COMPACT_LABEL_DATASET } from "@/styles/compact-label";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { partitionProjects, getGroupOrder, type ProjectGroup } from "./model";
import { useSidebarGroupsStore } from "./store";

const ThemedChevron = withUnistyles(ChevronRight);
const ThemedGrip = withUnistyles(GripVertical);
const ThemedMore = withUnistyles(MoreHorizontal);
const NATIVE_GROUP_HOLD_DELAY_MS = 220;
const iconColorMuted = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const iconColorSubtle = (theme: Theme) => ({ color: theme.colors.foregroundExtraMuted });
const iconColorActive = (theme: Theme) => ({ color: theme.colors.foregroundSidebar });
const NOOP_DRAG = () => {};
const projectKey = (project: SidebarProjectEntry) => project.projectKey;
const WEB_GRAB_CURSOR = inlineUnistylesStyle({ cursor: "grab" } as unknown as ViewStyle);
const WEB_GRABBING_CURSOR = inlineUnistylesStyle({ cursor: "grabbing" } as unknown as ViewStyle);

interface GroupedProjectListProps {
  projects: SidebarProjectEntry[];
  reorderEnabled: boolean;
  renderItem(info: DraggableRenderItemInfo<SidebarProjectEntry>): React.ReactElement;
  onReorder(projects: SidebarProjectEntry[]): void;
  extraData: string;
  nestable: boolean;
  parentGestureRef?: MutableRefObject<GestureType | undefined>;
}
interface GroupSection {
  id: string;
  group: ProjectGroup | null;
  projects: SidebarProjectEntry[];
  collapsed: boolean;
}
type GroupSortState =
  | { status: "idle" | "dragging" }
  | { status: "saving"; order: (string | null)[] }
  | { status: "error"; order: (string | null)[]; message: string };
const groupKey = (section: GroupSection) => section.id;

export function GroupedProjectList(props: GroupedProjectListProps) {
  const data = useSidebarGroupsStore((state) => state.data);
  const [sort, setSort] = useState<GroupSortState>({ status: "idle" });
  const suppressNextClickRef = useRef(false);
  const sections = useMemo(() => {
    const partition = partitionProjects(data, props.projects);
    const byId = new Map(partition.groups.map((group) => [group.id, group]));
    const order = sort.status === "saving" ? sort.order : getGroupOrder(data);
    return order.map((id): GroupSection => {
      if (id === null)
        return {
          id: "ungrouped",
          group: null,
          projects: partition.ungrouped,
          collapsed: data.ungroupedCollapsed,
        };
      const group = byId.get(id);
      if (!group) throw new Error("工作区分组不存在");
      return { id, group, projects: group.projects, collapsed: group.collapsed };
    });
  }, [data, props.projects, sort]);
  const reorderProjects = useCallback(
    (next: SidebarProjectEntry[]) => {
      const keys = new Set(next.map(projectKey));
      let index = 0;
      props.onReorder(
        props.projects.map((project) => (keys.has(project.projectKey) ? next[index++] : project)),
      );
    },
    [props],
  );
  const saveOrder = useCallback((order: (string | null)[]) => {
    setSort({ status: "saving", order });
    void useSidebarGroupsStore
      .getState()
      .setGroupOrder(order)
      .then(() => setSort({ status: "idle" }))
      .catch((error: unknown) =>
        setSort({
          status: "error",
          order,
          message:
            error instanceof Error && error.name === "QuotaExceededError"
              ? "本地存储空间不足，排序未保存"
              : "排序未保存",
        }),
      );
  }, []);
  const reorder = useCallback(
    (next: GroupSection[]) => {
      const order = next.map((section) => (section.group === null ? null : section.id));
      const current = getGroupOrder(data);
      if (order.every((id, index) => id === current[index])) return;
      saveOrder(order);
    },
    [saveOrder, data],
  );
  const retry = useCallback(() => {
    if (sort.status === "error") saveOrder(sort.order);
  }, [sort, saveOrder]);
  const begin = useCallback(() => {
    suppressNextClickRef.current = true;
    setSort({ status: "dragging" });
  }, []);
  const release = useCallback(() => {
    setSort((current) => (current.status === "dragging" ? { status: "idle" } : current));
    if (isWeb) {
      // 拖动结束后的 mouseup 可能在同一帧触发一次 click，延迟一帧清除避免误触折叠。
      setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 0);
    } else {
      suppressNextClickRef.current = false;
    }
  }, []);
  const consumeSuppressedClick = useCallback(() => {
    if (!suppressNextClickRef.current) return false;
    suppressNextClickRef.current = false;
    return true;
  }, []);
  const renderSection = useCallback(
    ({ item, index, drag, isActive, dragHandleProps }: DraggableRenderItemInfo<GroupSection>) => (
      <ProjectGroupSection
        {...props}
        isFirst={index === 0}
        projects={item.projects}
        group={item.group}
        collapsed={item.collapsed}
        onReorder={reorderProjects}
        sorting={sort.status === "dragging"}
        dragging={isActive}
        drag={drag}
        dragHandleProps={dragHandleProps}
        consumeSuppressedClick={consumeSuppressedClick}
      />
    ),
    [consumeSuppressedClick, props, reorderProjects, sort.status],
  );
  return (
    <View>
      {sort.status === "error" ? (
        <Pressable
          onPress={retry}
          accessibilityRole="button"
          testID="sidebar-groups-order-retry"
          style={styles.sortError}
        >
          <Text style={styles.sortErrorText}>{sort.message}，重试</Text>
        </Pressable>
      ) : null}
      <DraggableList
        data={sections}
        keyExtractor={groupKey}
        renderItem={renderSection}
        onDragEnd={reorder}
        onDragBegin={begin}
        onDragRelease={release}
        scrollEnabled={false}
        useDragHandle
        nestable={props.nestable}
        simultaneousGestureRef={props.parentGestureRef}
        testID="sidebar-custom-groups"
      />
    </View>
  );
}

interface GroupHeaderActionsProps {
  group: ProjectGroup;
  visible: boolean;
  menuOpen: boolean;
  pending: boolean;
  onFocus(): void;
  onBlur(): void;
  onMenuChange(open: boolean): void;
  reportError(error: unknown): void;
}
function GroupHeaderActions({
  group,
  visible,
  menuOpen,
  pending,
  onFocus,
  onBlur,
  onMenuChange,
  reportError,
}: GroupHeaderActionsProps) {
  const actionStyle = useMemo(() => [styles.action, !visible && styles.hidden], [visible]);
  const moreTriggerStyle = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.more,
      (Boolean(hovered) || pressed || menuOpen) && styles.moreHovered,
    ],
    [menuOpen],
  );
  const openRename = useCallback(
    () => useSidebarGroupsStore.getState().openDialog({ projectKey: null, group }),
    [group],
  );
  const remove = useCallback(() => {
    void confirmDialog({
      title: `删除“${group.name}”？`,
      message: "工作区会移至未分组，不会删除。",
      confirmLabel: "删除分组",
      cancelLabel: "取消",
      destructive: true,
    })
      .then((confirmed) =>
        confirmed ? useSidebarGroupsStore.getState().removeGroup(group.id) : undefined,
      )
      .catch(reportError);
  }, [group, reportError]);

  return (
    <View style={actionStyle} pointerEvents={visible ? "auto" : "none"}>
      <DropdownMenu typography="sidebar" compact onOpenChange={onMenuChange}>
        <DropdownMenuTrigger
          onFocus={onFocus}
          onBlur={onBlur}
          accessibilityLabel={`${group.name}分组操作`}
          style={moreTriggerStyle}
          testID={`sidebar-group-menu-${group.id}`}
        >
          <ThemedMore size={14} uniProps={menuOpen ? iconColorActive : iconColorMuted} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" width={180}>
          <DropdownMenuItem onSelect={openRename} disabled={pending}>
            重命名分组
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={remove} disabled={pending} destructive>
            删除分组
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </View>
  );
}

interface GroupMembersRailProps {
  id: string;
  projects: SidebarProjectEntry[];
  collapsed: boolean;
  hideMembers: boolean;
  highlighted: boolean;
  reorderEnabled: boolean;
  renderItem(info: DraggableRenderItemInfo<SidebarProjectEntry>): React.ReactElement;
  onReorder(projects: SidebarProjectEntry[]): void;
  extraData: string;
  nestable: boolean;
  parentGestureRef?: MutableRefObject<GestureType | undefined>;
}
function GroupMembersRail({
  id,
  projects,
  collapsed,
  hideMembers,
  highlighted,
  reorderEnabled,
  renderItem,
  onReorder,
  extraData,
  nestable,
  parentGestureRef,
}: GroupMembersRailProps) {
  return (
    <View style={hideMembers ? styles.sortingMembers : undefined}>
      <DisclosureContent expanded={!collapsed}>
        {() => (
          <View
            style={[styles.members, highlighted && styles.membersHighlighted]}
            testID={`sidebar-group-rail-${id}`}
          >
            {reorderEnabled ? (
              <DraggableList
                data={projects}
                keyExtractor={projectKey}
                renderItem={renderItem}
                onDragEnd={onReorder}
                extraData={extraData}
                useDragHandle
                scrollEnabled={false}
                nestable={nestable}
                simultaneousGestureRef={parentGestureRef}
                testID={`sidebar-group-members-${id}`}
              />
            ) : (
              projects.map((item, itemIndex) => (
                <View key={item.projectKey}>
                  {renderItem({ item, index: itemIndex, drag: NOOP_DRAG, isActive: false })}
                </View>
              ))
            )}
            {projects.length === 0 ? (
              <Text dataSet={COMPACT_LABEL_DATASET} style={styles.empty}>
                暂无工作区
              </Text>
            ) : null}
          </View>
        )}
      </DisclosureContent>
    </View>
  );
}

interface GroupHeaderBarProps {
  id: string;
  name: string;
  group: ProjectGroup | null;
  projectCount: number;
  collapsed: boolean;
  pending: boolean;
  dragging: boolean;
  isHovered: boolean;
  menuOpen: boolean;
  focused: boolean;
  compact: boolean;
  drag: () => void;
  dragHandleProps?: DraggableRenderItemInfo<GroupSection>["dragHandleProps"];
  onToggle(): void;
  onFocus(): void;
  onBlur(): void;
  onMenuChange(open: boolean): void;
  reportError(error: unknown): void;
}
function GroupHeaderBar({
  id,
  name,
  group,
  projectCount,
  collapsed,
  pending,
  dragging,
  isHovered,
  menuOpen,
  focused,
  compact,
  drag,
  dragHandleProps,
  onToggle,
  onFocus,
  onBlur,
  onMenuChange,
  reportError,
}: GroupHeaderBarProps) {
  const isEmpty = projectCount === 0;
  const highlighted = isHovered || menuOpen || dragging;
  const menuVisible = isHovered || isNative || compact || menuOpen || focused;
  const gripVisible = isWeb && (isHovered || dragging || focused);
  const gripStyle = useMemo(
    () => [styles.gripSlot, !gripVisible && styles.hidden, isWeb && WEB_GRAB_CURSOR],
    [gripVisible],
  );

  return (
    <>
      <View
        style={[
          styles.headerBackground,
          highlighted && styles.headerHovered,
          dragging && styles.draggingHeader,
        ]}
        pointerEvents="none"
      />
      <GroupHeaderToggle
        name={name}
        id={id}
        pending={pending}
        dragging={dragging}
        drag={drag}
        dragHandleProps={dragHandleProps}
        onPress={onToggle}
        onFocus={onFocus}
        onBlur={onBlur}
        expanded={!collapsed}
      >
        <View style={styles.chevronSlot}>
          <DisclosureChevron expanded={!collapsed}>
            <ThemedChevron size={12} uniProps={highlighted ? iconColorActive : iconColorSubtle} />
          </DisclosureChevron>
        </View>
        <Text
          dataSet={COMPACT_LABEL_DATASET}
          numberOfLines={1}
          style={[styles.name, highlighted && styles.nameHighlighted]}
        >
          {name}
        </Text>
        <View style={[styles.countBadge, isEmpty && styles.countBadgeEmpty]}>
          <Text
            dataSet={COMPACT_LABEL_DATASET}
            style={[styles.count, isEmpty && styles.countEmpty]}
          >
            {projectCount}
          </Text>
        </View>
        <View style={styles.headerSpacer} />
        {isWeb ? (
          <View style={gripStyle} aria-hidden testID={`sidebar-group-drag-grip-${id}`}>
            <ThemedGrip size={12} uniProps={dragging ? iconColorActive : iconColorSubtle} />
          </View>
        ) : null}
      </GroupHeaderToggle>
      {group ? (
        <GroupHeaderActions
          group={group}
          visible={menuVisible}
          menuOpen={menuOpen}
          pending={pending}
          onFocus={onFocus}
          onBlur={onBlur}
          onMenuChange={onMenuChange}
          reportError={reportError}
        />
      ) : null}
    </>
  );
}

interface ProjectGroupSectionProps extends GroupedProjectListProps {
  isFirst: boolean;
  group: ProjectGroup | null;
  collapsed: boolean;
  sorting: boolean;
  dragging: boolean;
  drag: () => void;
  dragHandleProps?: DraggableRenderItemInfo<GroupSection>["dragHandleProps"];
  consumeSuppressedClick(): boolean;
}
function ProjectGroupSection({
  isFirst,
  group,
  collapsed,
  projects,
  reorderEnabled,
  renderItem,
  onReorder,
  extraData,
  nestable,
  parentGestureRef,
  sorting,
  dragging,
  drag,
  dragHandleProps,
  consumeSuppressedClick,
}: ProjectGroupSectionProps) {
  const { isHovered, hoverHandlers, revalidateHover } = useSidebarRowHover();
  const compact = useIsCompactFormFactor();
  const [menuOpen, setMenuOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const onFocus = useCallback(() => setFocused(true), []);
  const onBlur = useCallback(() => setFocused(false), []);
  const toast = useToast();
  const pending = useSidebarGroupsStore((state) => state.pending > 0);
  const name = group === null ? "未分组" : group.name;
  const id = group === null ? "ungrouped" : group.id;
  const headerHighlighted = isHovered || menuOpen || dragging;
  const reportError = useCallback(
    (error: unknown) => toast.error(error instanceof Error ? error.message : "分组保存失败"),
    [toast],
  );
  const toggle = useCallback(() => {
    if (consumeSuppressedClick()) return;
    void useSidebarGroupsStore
      .getState()
      .toggleCollapsed(group === null ? null : group.id)
      .catch(reportError);
  }, [consumeSuppressedClick, group, reportError]);
  const onMenuChange = useCallback(
    (open: boolean) => {
      setMenuOpen(open);
      if (!open) revalidateHover();
    },
    [revalidateHover],
  );
  // 仅折叠被拖动的当前分组，避免上方兄弟分组突然塌缩把拖动目标拽离鼠标指针；
  // 原生端列表由原生手势驱动，继续在排序态收起全部成员以便快速落位。
  const hideMembers = isNative ? sorting : dragging;
  const showDivider = !isFirst && !dragging;

  return (
    <View
      style={[styles.section, !isFirst && styles.sectionSpaced]}
      testID={`sidebar-custom-group-${id}`}
    >
      {showDivider ? <View style={styles.sectionDivider} pointerEvents="none" /> : null}
      <View style={[styles.header, pending && styles.pending]} {...hoverHandlers}>
        <GroupHeaderBar
          id={id}
          name={name}
          group={group}
          projectCount={projects.length}
          collapsed={collapsed}
          pending={pending}
          dragging={dragging}
          isHovered={isHovered}
          menuOpen={menuOpen}
          focused={focused}
          compact={compact}
          drag={drag}
          dragHandleProps={dragHandleProps}
          onToggle={toggle}
          onFocus={onFocus}
          onBlur={onBlur}
          onMenuChange={onMenuChange}
          reportError={reportError}
        />
      </View>
      <GroupMembersRail
        id={id}
        projects={projects}
        collapsed={collapsed}
        hideMembers={hideMembers}
        highlighted={headerHighlighted}
        reorderEnabled={reorderEnabled}
        renderItem={renderItem}
        onReorder={onReorder}
        extraData={extraData}
        nestable={nestable}
        parentGestureRef={parentGestureRef}
      />
    </View>
  );
}

interface GroupHeaderToggleProps {
  id: string;
  name: string;
  pending: boolean;
  dragging: boolean;
  drag(): void;
  dragHandleProps?: DraggableRenderItemInfo<GroupSection>["dragHandleProps"];
  onFocus(): void;
  onBlur(): void;
  onPress(): void;
  expanded: boolean;
  children: ReactNode;
}
function GroupHeaderToggle({
  id,
  name,
  pending,
  dragging,
  drag,
  dragHandleProps,
  onFocus,
  onBlur,
  onPress,
  expanded,
  children,
}: GroupHeaderToggleProps) {
  const accessibilityState = useMemo(() => ({ expanded }), [expanded]);
  return isWeb ? (
    <View
      {...dragHandleProps?.attributes}
      {...(pending ? undefined : dragHandleProps?.listeners)}
      ref={dragHandleProps?.setActivatorNodeRef}
      style={[styles.toggle, dragging && WEB_GRABBING_CURSOR]}
      onClick={pending ? undefined : onPress}
      aria-expanded={expanded}
      onFocus={onFocus}
      onBlur={onBlur}
      accessibilityRole="button"
      accessibilityLabel={name}
      aria-disabled={pending}
      tabIndex={pending ? -1 : 0}
      testID={`sidebar-group-toggle-${id}`}
    >
      {children}
    </View>
  ) : (
    <Pressable
      onLongPress={drag}
      delayLongPress={NATIVE_GROUP_HOLD_DELAY_MS}
      onPress={onPress}
      onFocus={onFocus}
      onBlur={onBlur}
      disabled={pending}
      style={nativeHeaderStyle}
      accessibilityState={accessibilityState}
      accessibilityRole="button"
      accessibilityLabel={name}
      testID={`sidebar-group-toggle-${id}`}
    >
      {children}
    </Pressable>
  );
}

function nativeHeaderStyle({ pressed }: PressableStateCallbackType) {
  return [styles.toggle, pressed && styles.headerHovered];
}

const styles = StyleSheet.create((theme) => {
  const groupNameFontSize = Math.max(11, Math.round(theme.fontSize.sidebar * 0.8));
  const countFontSize = Math.max(10, Math.round(theme.fontSize.sidebar * 0.72));
  const emptyFontSize = Math.max(11, Math.round(theme.fontSize.sidebar * 0.8));

  return {
    pending: { opacity: 0.6 },
    sortingMembers: { display: "none" },
    section: { marginTop: 2 },
    sectionSpaced: { marginTop: theme.spacing[2] },
    sectionDivider: {
      height: theme.borderWidth[1],
      backgroundColor: theme.colors.border,
      marginHorizontal: theme.spacing[2],
      marginBottom: theme.spacing[2],
    },
    header: {
      flexDirection: "row",
      alignItems: "center",
      position: "relative",
      minHeight: { xs: 44, md: 28 },
      paddingRight: theme.spacing[1],
    },
    headerBackground: {
      position: "absolute",
      inset: 0,
      borderRadius: theme.borderRadius.md,
    },
    headerHovered: {
      backgroundColor: theme.colors.surfaceSidebarHover,
    },
    draggingHeader: {
      backgroundColor: theme.colors.surface2,
      borderWidth: theme.borderWidth[1],
      borderColor: theme.colors.borderAccent,
      ...theme.shadow.md,
    },
    sortError: { padding: theme.spacing[2] },
    sortErrorText: { color: theme.colors.destructive, fontSize: theme.fontSize.sidebar },
    toggle: {
      flex: 1,
      minWidth: 0,
      minHeight: { xs: 44, md: 28 },
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[1.5],
      paddingLeft: theme.spacing[2],
      paddingRight: theme.spacing[1],
      userSelect: "none",
      cursor: "pointer",
      borderRadius: theme.borderRadius.md,
    },
    chevronSlot: {
      width: 16,
      height: 16,
      alignItems: "center",
      justifyContent: "center",
      flexShrink: 0,
    },
    name: {
      flexShrink: 1,
      minWidth: 0,
      color: theme.colors.foregroundMuted,
      fontSize: groupNameFontSize,
      lineHeight: Math.ceil(groupNameFontSize * 1.35),
      fontWeight: theme.fontWeight.medium,
      letterSpacing: 0.25,
    },
    nameHighlighted: {
      color: theme.colors.foregroundSidebar,
    },
    countBadge: {
      minWidth: 18,
      height: 16,
      paddingHorizontal: 5,
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.surface2,
      alignItems: "center",
      justifyContent: "center",
      flexShrink: 0,
    },
    countBadgeEmpty: {
      backgroundColor: "transparent",
      paddingHorizontal: 2,
      minWidth: 14,
    },
    count: {
      fontSize: countFontSize,
      lineHeight: 14,
      color: theme.colors.foregroundMuted,
      fontWeight: theme.fontWeight.medium,
      fontVariant: ["tabular-nums"],
    },
    countEmpty: {
      color: theme.colors.foregroundExtraMuted,
      fontWeight: theme.fontWeight.normal,
    },
    headerSpacer: {
      flex: 1,
      minWidth: theme.spacing[1],
    },
    gripSlot: {
      width: 18,
      height: 20,
      alignItems: "center",
      justifyContent: "center",
      flexShrink: 0,
    },
    action: {
      width: { xs: 44, md: 22 },
      height: { xs: 44, md: 22 },
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      flexShrink: 0,
    },
    hidden: { opacity: 0 },
    more: {
      width: { xs: 44, md: 22 },
      height: { xs: 44, md: 22 },
      borderRadius: theme.borderRadius.sm,
      alignItems: "center",
      justifyContent: "center",
    },
    moreHovered: {
      backgroundColor: theme.colors.surface2,
    },
    // 纵向引导线精准落在左侧 16px 折叠箭头槽位中心（8px 左边距 + 8px 槽位半径 - 0.5px 线宽）。
    members: {
      marginLeft: 15,
      paddingLeft: 6,
      paddingTop: 2,
      paddingBottom: 2,
      borderLeftWidth: theme.borderWidth[1],
      borderLeftColor: theme.colors.border,
    },
    membersHighlighted: {
      borderLeftColor: theme.colors.borderAccent,
    },
    empty: {
      fontSize: emptyFontSize,
      lineHeight: Math.ceil(emptyFontSize * 1.4),
      color: theme.colors.foregroundExtraMuted,
      paddingVertical: 5,
      paddingLeft: theme.spacing[2],
    },
  };
});
