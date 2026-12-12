import { CalendarOutlined, CheckCircleOutlined } from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Collapse, Flex, Space, Tag, Typography } from "antd";
import { Collapse as MobileCollapse, Tag as MobileTag } from "antd-mobile";
import { isMobileViewport } from "../../components/ui/useOverlayLayout";
import { Modal } from "../../components/ui/Modal";
import { useEffect, useRef, useState } from "react";

import { useAcknowledgeReleaseAnnouncements, useReleaseAnnouncementHistory } from "../../api/administration";
import { SYSTEM_RELEASE_NOTES } from "../../releaseNotes";
import { APP_VERSION } from "../../version";
import { unreadReleaseNotes } from "./releaseAnnouncementModel";

export function ReleaseAnnouncementModal({ actorId }: { actorId: string }) {
  const status = useReleaseAnnouncementHistory(actorId);
  const acknowledgement = useAcknowledgeReleaseAnnouncements(actorId);
  const notes = status.data
    ? unreadReleaseNotes(SYSTEM_RELEASE_NOTES, APP_VERSION, status.data.acknowledgedVersions)
    : [];
  const [dismissed, setDismissed] = useState(false);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  const focusFrame = useRef<number | null>(null);
  const submitting = useRef(false);
  const open = notes.length > 0 && !dismissed;
  useEffect(
    () => () => {
      if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    },
    [],
  );

  function acknowledge(showHistory = false) {
    if (submitting.current || !notes.length) return;
    submitting.current = true;
    // Submit only the versions in this dialog; an update in another tab is not implicitly read.
    acknowledgement.mutate(
      notes.map((note) => note.version),
      {
        onSuccess: () => {
          setDismissed(true);
          if (showHistory) window.location.assign("/docs/releases/");
        },
        onSettled: () => {
          submitting.current = false;
        },
      },
    );
  }

  return (
    <Modal
      afterOpenChange={(isOpen) => {
        if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
        focusFrame.current = isOpen
          ? requestAnimationFrame(() => {
              focusFrame.current = null;
              confirmButtonRef.current?.focus();
            })
          : null;
      }}
      centered
      className="app-modal-root release-announcement-modal"
      closable={!acknowledgement.isPending}
      destroyOnHidden
      footer={
        <Flex gap={8} justify="end" wrap>
          <Button disabled={acknowledgement.isPending} onClick={() => acknowledge(true)}>
            查看完整更新记录
          </Button>
          <Button
            ref={confirmButtonRef}
            aria-label="我知道了"
            aria-busy={acknowledgement.isPending}
            type="primary"
            loading={acknowledgement.isPending}
            onClick={() => acknowledge()}
          >
            我知道了
          </Button>
        </Flex>
      }
      keyboard={!acknowledgement.isPending}
      mask={{ closable: false }}
      open={open}
      title="系统更新"
      width={600}
      onCancel={() => acknowledge()}
    >
      <Flex vertical gap={16} data-ui="release-announcement">
        {acknowledgement.isError ? <Alert type="error" showIcon title="确认未成功，请重试。" /> : null}
        <ReleasePanels key={notes.map((note) => note.version).join(",")} notes={notes} />
      </Flex>
    </Modal>
  );
}

function ReleasePanels({ notes }: { notes: typeof SYSTEM_RELEASE_NOTES }) {
  // Keep the same panel renderer and expansion state until the dialog closes.
  const [mobile] = useState(isMobileViewport);
  const defaultActiveKey = notes
    .filter((note, index) => notes.length <= 3 || note.version.endsWith(".0") || index === notes.length - 1)
    .map((note) => note.version);
  const [expanded, setExpanded] = useState(defaultActiveKey);
  const items = notes.map((note) => ({
    key: note.version,
    label: (
      <Typography.Text strong>
        {note.version} · {note.title}
      </Typography.Text>
    ),
    children: (
      <Flex vertical gap={16}>
        <Space size={8} wrap>
          {note.build ? (
            mobile ? (
              <MobileTag color="primary">Build {note.build}</MobileTag>
            ) : (
              <Tag color="blue">Build {note.build}</Tag>
            )
          ) : null}
          {note.releasedAt ? (
            <Typography.Text type="secondary">
              <CalendarOutlined aria-hidden /> {note.releasedAt}
            </Typography.Text>
          ) : null}
        </Space>
        <ul className="release-announcement-items">
          {note.items.map((item) => (
            <li key={item}>
              <CheckCircleOutlined aria-hidden />
              <Typography.Text>{item}</Typography.Text>
            </li>
          ))}
        </ul>
        {note.note || note.notes ? (
          <Typography.Paragraph className="release-announcement-note" type="secondary">
            {note.note || note.notes}
          </Typography.Paragraph>
        ) : null}
      </Flex>
    ),
  }));
  if (!mobile) return <Collapse defaultActiveKey={defaultActiveKey} items={items} />;
  return (
    <MobileCollapse activeKey={expanded} onChange={setExpanded}>
      {items.map((item) => (
        <MobileCollapse.Panel
          key={item.key}
          destroyOnClose
          title={
            <span
              role="button"
              tabIndex={0}
              aria-expanded={expanded.includes(item.key)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  event.currentTarget.click();
                }
              }}
            >
              {item.label}
            </span>
          }
        >
          {item.children}
        </MobileCollapse.Panel>
      ))}
    </MobileCollapse>
  );
}
