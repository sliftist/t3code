import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthStandardClientScopes,
  type EnvironmentId,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { T, useGT, useMessages, Var } from "gt-react";
import { ChevronRightIcon, QrCodeIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { useNowSecond } from "../../hooks/useNowSecond";
import {
  buildDeviceInviteUrl,
  type DeviceInviteMachine,
  reachableOrigin,
} from "../../lib/deviceInvite";
import { cn } from "../../lib/utils";
import { authEnvironment } from "../../state/auth";
import {
  type EnvironmentPresentation,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatExpiresInLabel } from "../../timestampFormat";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Button } from "../ui/button";
import { QRCodeSvg } from "../ui/qr-code";
import { Spinner } from "../ui/spinner";
import { settingsScopeEnvironmentLabel } from "./settingsScopeAxis";
import { SettingsSection } from "./settingsLayout";

const ALL_MACHINES = "all";

interface Machine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /** Null for the machine that serves this page: the device signs in to the page itself. */
  readonly host: string | null;
  readonly address: string;
  readonly icon: ReactNode;
  /** Why no code can be made for it, or null when one can. */
  readonly blocked: string | null;
}

type DeviceCode =
  | { readonly phase: "creating" }
  | { readonly phase: "failed"; readonly message: string }
  | {
      readonly phase: "ready";
      readonly url: string;
      readonly expiresAt: string;
      /** Machines asked for that gave no code, with why. */
      readonly missing: ReadonlyArray<{ readonly label: string; readonly message: string }>;
    };

/** The address of a saved machine that another device can use too. */
function sharedAddress(environment: EnvironmentPresentation): string | null {
  return (
    reachableOrigin(environment.displayUrl) ??
    (environment.serverConfig?.directEndpoints ?? [])
      .map((endpoint) => reachableOrigin(endpoint.httpBaseUrl))
      .find((origin) => origin !== null) ??
    null
  );
}

/**
 * QR codes that connect another device to the machines this browser is connected to: one code for
 * all of them, or one machine at a time. Each code holds the same one-time links Authorized
 * clients makes, so a machine only gives one to a browser that may manage its access.
 */
export function ConnectDeviceSection() {
  const gt = useGT();
  const m = useMessages();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const listed = environments.filter(
    ({ environmentId, entry }) => environmentId === primaryEnvironmentId || entry.enabled,
  );
  const mayCreate = useEnvironmentsWithScope(listed, AuthAccessWriteScope);
  const createPairingCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });
  const [openId, setOpenId] = useState<string | null>(null);
  const [code, setCode] = useState<DeviceCode | null>(null);
  // Only the newest request may show its code.
  const requestRef = useRef(0);

  const pageOrigin = reachableOrigin(window.location.origin);
  if (primaryEnvironmentId === null || window.desktopBridge !== undefined) return null;

  const machines = listed
    .map((environment): Machine => {
      const { environmentId } = environment;
      const own = environmentId === primaryEnvironmentId;
      const host = own ? null : sharedAddress(environment);
      return {
        environmentId,
        label: settingsScopeEnvironmentLabel(environment, listed),
        host,
        address: (own ? pageOrigin : host) ?? "",
        icon: (
          <EnvironmentMachineIcon
            aria-hidden
            kind={resolveEnvironmentMachineKind(environment.serverConfig)}
            className="size-4 shrink-0 text-muted-foreground"
          />
        ),
        blocked:
          environment.connection.phase !== "connected"
            ? gt`Offline`
            : !mayCreate.has(environmentId)
              ? gt`This browser may not create codes for it`
              : !own && host === null
                ? gt`It has no address other devices can reach`
                : null,
      };
    })
    .toSorted(
      (left, right) =>
        Number(left.host !== null) - Number(right.host !== null) ||
        left.label.localeCompare(right.label),
    );
  const available = machines.filter((machine) => machine.blocked === null);

  const createCode = async (id: string, wanted: ReadonlyArray<Machine>) => {
    if (pageOrigin === null) return;
    const request = ++requestRef.current;
    setOpenId(id);
    setCode({ phase: "creating" });
    const created: Array<{ machine: Machine; token: string; expiresAt: number }> = [];
    const missing: Array<{ label: string; message: string }> = [];
    await Promise.all(
      wanted.map(async (machine) => {
        const result = await createPairingCredential({
          environmentId: machine.environmentId,
          input: {
            scopes: AuthStandardClientScopes.filter((scope) =>
              readEnvironmentScope(machine.environmentId, scope),
            ),
          },
        });
        if (result._tag === "Success") {
          created.push({
            machine,
            token: result.value.credential,
            expiresAt: DateTime.toEpochMillis(result.value.expiresAt),
          });
          return;
        }
        const error = isAtomCommandInterrupted(result) ? null : squashAtomCommandFailure(result);
        missing.push({
          label: machine.label,
          message: thrownErrorMessage(error, m) ?? gt`It did not answer`,
        });
      }),
    );
    if (request !== requestRef.current) return;
    if (created.length === 0) {
      setCode({
        phase: "failed",
        message: missing.map(({ label, message }) => `${label}: ${message}`).join("\n"),
      });
      return;
    }
    setCode({
      phase: "ready",
      url: buildDeviceInviteUrl(
        pageOrigin,
        created
          .toSorted((left, right) => wanted.indexOf(left.machine) - wanted.indexOf(right.machine))
          .map(({ machine, token }): DeviceInviteMachine => ({ host: machine.host, token })),
      ),
      expiresAt: new Date(Math.min(...created.map(({ expiresAt }) => expiresAt))).toISOString(),
      missing,
    });
  };
  const toggle = (id: string, wanted: ReadonlyArray<Machine>) => {
    if (openId === id) {
      requestRef.current += 1;
      setOpenId(null);
      setCode(null);
      return;
    }
    void createCode(id, wanted);
  };

  return (
    <SettingsSection
      id="connect-device"
      title={gt`Connect another device`}
      description={
        pageOrigin === null
          ? gt`Open T3 Code at this machine's network address instead of ${{ host: window.location.host }} to make codes other devices can scan.`
          : gt`Click a machine to show its QR code, then scan it with the phone or tablet.`
      }
    >
      {available.length > 1 && pageOrigin !== null ? (
        <DeviceCodeRow
          title={gt`All ${{ count: available.length }} machines`}
          detail={gt`One code that adds them all`}
          icon={<QrCodeIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
          code={openId === ALL_MACHINES ? code : null}
          onToggle={() => toggle(ALL_MACHINES, available)}
          onRenew={() => void createCode(ALL_MACHINES, available)}
        />
      ) : null}
      {machines.map((machine) => (
        <DeviceCodeRow
          key={machine.environmentId}
          title={machine.label}
          detail={machine.blocked ?? machine.address}
          icon={machine.icon}
          disabled={machine.blocked !== null || pageOrigin === null}
          code={openId === machine.environmentId ? code : null}
          onToggle={() => toggle(machine.environmentId, [machine])}
          onRenew={() => void createCode(machine.environmentId, [machine])}
        />
      ))}
    </SettingsSection>
  );
}

function DeviceCodeRow({
  title,
  detail,
  icon,
  disabled = false,
  code,
  onToggle,
  onRenew,
}: {
  readonly title: string;
  readonly detail: string;
  readonly icon: ReactNode;
  readonly disabled?: boolean;
  /** The row's code while it is open, or null. */
  readonly code: DeviceCode | null;
  readonly onToggle: () => void;
  readonly onRenew: () => void;
}) {
  const open = code !== null;
  return (
    <div className="first:rounded-t-xl last:rounded-b-xl">
      <button
        type="button"
        aria-expanded={open}
        disabled={disabled}
        onClick={onToggle}
        className="flex min-h-12 w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-left outline-none hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent sm:px-4"
      >
        {icon}
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{title}</span>
        <span className="min-w-0 truncate text-xs text-muted-foreground">{detail}</span>
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 text-muted-foreground", open && "rotate-90")}
        />
      </button>
      {code === null ? null : (
        <div className="flex flex-col items-center gap-3 px-3 pt-1 pb-4 sm:px-4">
          {code.phase === "creating" ? (
            <Spinner size="sm" />
          ) : code.phase === "failed" ? (
            <p className="text-xs whitespace-pre-wrap text-destructive">{code.message}</p>
          ) : (
            <ReadyCode code={code} onRenew={onRenew} />
          )}
        </div>
      )}
    </div>
  );
}

function ReadyCode({
  code,
  onRenew,
}: {
  readonly code: Extract<DeviceCode, { readonly phase: "ready" }>;
  readonly onRenew: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const now = useNowSecond();
  const expired = Date.parse(code.expiresAt) <= now;
  return (
    <>
      {expired ? null : (
        <>
          <div className="rounded-xl bg-white p-3">
            <QRCodeSvg
              value={code.url}
              size={260}
              level="L"
              marginSize={2}
              title={gt`Scan to connect the device`}
            />
          </div>
          <code
            data-broadcast-private
            className="max-w-full font-mono text-2xs break-all text-muted-foreground select-all"
          >
            {code.url}
          </code>
        </>
      )}
      {code.missing.map(({ label, message }) => (
        <p key={label} className="text-xs text-warning">
          <T>
            Left out <Var>{label}</Var>: <Var>{message}</Var>
          </T>
        </p>
      ))}
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>
          {formatExpiresInLabel(code.expiresAt, now, m)}
          {expired ? null : (
            <>
              {" · "}
              <T>Works once</T>
            </>
          )}
        </span>
        <Button size="xs" variant="outline" onClick={onRenew}>
          <T>New code</T>
        </Button>
      </div>
    </>
  );
}
