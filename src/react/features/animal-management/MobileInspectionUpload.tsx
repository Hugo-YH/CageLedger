import { Button, ImageUploader, type ImageUploaderRef } from "antd-mobile";
import { useLayoutEffect, useRef } from "react";

interface Props {
  accept: string;
  label: string;
  multiple?: boolean;
  disabled?: boolean;
  onFiles: (files: File[]) => void;
}

/** Forward originals without compression. Finding photos are submitted only
 * after confirmation, catalog references use their own existing mutation. */
export function MobileInspectionUpload({ accept, label, multiple = false, disabled = false, onFiles }: Props) {
  const ref = useRef<ImageUploaderRef>(null);
  useLayoutEffect(() => {
    const input = ref.current?.nativeElement;
    if (input) input.setAttribute("aria-label", label);
  }, [label, disabled]);
  return (
    <ImageUploader
      ref={ref}
      multiple={multiple}
      accept={accept}
      disableUpload={disabled}
      preview={false}
      deletable={false}
      beforeUpload={(file, batch) => {
        if (!disabled && file === batch[0]) onFiles(multiple ? batch : batch.slice(0, 1));
        return null;
      }}
      upload={(file) => Promise.resolve({ url: file.name })}
    >
      <Button
        tabIndex={-1}
        color="primary"
        fill="outline"
        disabled={disabled}
        onClick={() => ref.current?.nativeElement?.click()}
      >
        {label}
      </Button>
    </ImageUploader>
  );
}
