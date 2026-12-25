import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { SmartphoneIcon } from "lucide-react";

import { useServerConfigs } from "~/state/entities";

import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { QRCodeSvg } from "../ui/qr-code";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** Barmaja: a QR code of the standalone page's phone address; shown once both page settings are set. */
export function ChangeReviewPhoneButton({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const settings = useServerConfigs().get(environmentId)?.settings;
  const address = settings?.changeReviewPhoneAddress ?? "";
  if (address === "" || settings?.changeReviewPagePort == null) return null;
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={<Button size="icon-sm" variant="ghost" aria-label={gt`Open on phone`} />}
            />
          }
        >
          <SmartphoneIcon />
        </TooltipTrigger>
        <TooltipPopup side="bottom">{gt`Open on phone`}</TooltipPopup>
      </Tooltip>
      <PopoverPopup align="end">
        <div className="flex flex-col items-center gap-3">
          <PopoverTitle>
            <T>Open on phone</T>
          </PopoverTitle>
          <p className="max-w-56 text-center text-xs text-muted-foreground">
            <T>Scan with your phone camera.</T>
          </p>
          <div className="rounded-lg bg-white p-1.5">
            <QRCodeSvg
              value={address}
              size={160}
              level="M"
              marginSize={1}
              title={gt`Change review address`}
            />
          </div>
          <p className="max-w-56 break-all text-center font-mono text-xs">{address}</p>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
