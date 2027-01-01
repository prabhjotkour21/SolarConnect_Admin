import { savePreparedFileLocally } from './adminFilesApi';

export interface AdminDashboardDevice {
  deviceId: string;
  appId: string;
  ownerUserId: string | null;
  productVersion: string;
  registrationStatus: 'pending' | 'verified';
  appAliveAt: string;
  espAliveAt: string | null;
  currentFirmwareVersion: string | null;
  registeredAt: string;
}

export interface AdminDashboardUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  createdAt: string;
  lastLoginAt: string;
  devices: AdminDashboardDevice[];
}

export interface AdminDashboardSnapshot {
  counts: {
    users: number;
    devices: number;
    unassignedDevices: number;
  };
  users: AdminDashboardUser[];
  unassignedDevices: AdminDashboardDevice[];
}

function isAdminDashboardDevice(value: unknown): value is AdminDashboardDevice {
  return (
    typeof value === 'object' &&
    value !== null &&
    'deviceId' in value &&
    typeof value.deviceId === 'string' &&
    'appId' in value &&
    typeof value.appId === 'string' &&
    'ownerUserId' in value &&
    (typeof value.ownerUserId === 'string' || value.ownerUserId === null) &&
    'productVersion' in value &&
    typeof value.productVersion === 'string' &&
    'registrationStatus' in value &&
    (value.registrationStatus === 'pending' || value.registrationStatus === 'verified') &&
    'appAliveAt' in value &&
    typeof value.appAliveAt === 'string' &&
    'espAliveAt' in value &&
    (typeof value.espAliveAt === 'string' || value.espAliveAt === null) &&
    'currentFirmwareVersion' in value &&
    (typeof value.currentFirmwareVersion === 'string' ||
      value.currentFirmwareVersion === null) &&
    'registeredAt' in value &&
    typeof value.registeredAt === 'string'
  );
}

function isAdminDashboardUser(value: unknown): value is AdminDashboardUser {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'name' in value &&
    typeof value.name === 'string' &&
    'email' in value &&
    typeof value.email === 'string' &&
    'emailVerified' in value &&
    typeof value.emailVerified === 'boolean' &&
    'createdAt' in value &&
    typeof value.createdAt === 'string' &&
    'lastLoginAt' in value &&
    typeof value.lastLoginAt === 'string' &&
    'devices' in value &&
    Array.isArray(value.devices) &&
    value.devices.every(isAdminDashboardDevice)
  );
}

function isAdminDashboardSnapshot(value: unknown): value is AdminDashboardSnapshot {
  return (
    typeof value === 'object' &&
    value !== null &&
    'counts' in value &&
    typeof value.counts === 'object' &&
    value.counts !== null &&
    'users' in value.counts &&
    typeof value.counts.users === 'number' &&
    'devices' in value.counts &&
    typeof value.counts.devices === 'number' &&
    'unassignedDevices' in value.counts &&
    typeof value.counts.unassignedDevices === 'number' &&
    'users' in value &&
    Array.isArray(value.users) &&
    value.users.every(isAdminDashboardUser) &&
    'unassignedDevices' in value &&
    Array.isArray(value.unassignedDevices) &&
    value.unassignedDevices.every(isAdminDashboardDevice)
  );
}

async function readJsonResponse(response: Response): Promise<unknown> {
  const responseText = await response.text();
  let result: unknown;
  try {
    result = JSON.parse(responseText);
  } catch {
    throw new Error(
      response.ok
        ? 'The backend returned an invalid response.'
        : `Request failed with HTTP ${response.status}.`,
    );
  }

  if (!response.ok) {
    const message =
      typeof result === 'object' &&
      result !== null &&
      'error' in result &&
      typeof result.error === 'string'
        ? result.error
        : `Request failed with HTTP ${response.status}.`;
    throw new Error(message);
  }
  return result;
}

function getAdminHeaders(adminApiKey: string): Record<string, string> {
  const key = adminApiKey.trim();
  if (!key) {
    throw new Error('Enter the admin API key in the sidebar.');
  }
  return { 'x-admin-api-key': key };
}

export async function getAdminDashboard(
  adminApiKey: string,
): Promise<AdminDashboardSnapshot> {
  const response = await fetch('/api/admin/dashboard', {
    headers: getAdminHeaders(adminApiKey),
  });
  const result = await readJsonResponse(response);
  if (!isAdminDashboardSnapshot(result)) {
    throw new Error('The backend returned an unexpected users and devices format.');
  }
  return result;
}

// Display request packet for table 03 (see backend docs/flow.txt).
const DISPLAY_REQUEST_PACKET = '##494E56335030303102040103000099E0';
const DISPLAY_RESPONSE_ATTEMPTS = 10;

interface DeviceResponse {
  payloadText: string | null;
  payloadBase64: string;
  receivedAt: string;
  crcValid: boolean;
}

async function getLatestResponse(
  deviceUrl: string,
  headers: Record<string, string>,
): Promise<DeviceResponse | null> {
  const result = await readJsonResponse(await fetch(`${deviceUrl}/latest`, { headers }));
  return (result as { response: DeviceResponse | null }).response;
}

export async function requestDisplayFile(
  deviceId: string,
  adminApiKey: string,
  onOnline: () => void,
): Promise<string> {
  const deviceUrl = `/api/mqtt/devices/${encodeURIComponent(deviceId)}`;
  const headers = getAdminHeaders(adminApiKey);
  const previous = await getLatestResponse(deviceUrl, headers);

  await readJsonResponse(
    await fetch(`${deviceUrl}/request`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ payload: DISPLAY_REQUEST_PACKET }),
    }),
  );
  // The backend sends the display request only when the device is online.
  onOnline();

  // The device answers over MQTT, so check once per second for a new response.
  for (let attempt = 0; attempt < DISPLAY_RESPONSE_ATTEMPTS; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const latest = await getLatestResponse(deviceUrl, headers);
    if (latest && latest.receivedAt !== previous?.receivedAt) {
      if (!latest.crcValid) {
        throw new Error('The received data is invalid. Please request it again.');
      }
      return latest.payloadText ?? latest.payloadBase64;
    }
  }
  throw new Error('No response from the device. Please try again.');
}

export interface LogFileRecord {
  deviceId: string;
  fileNumber: number;
  fileName: string;
}

// null = offline, 0 = no log files.
interface DeviceStatus {
  lastFileNumber: number | null;
}

interface LogTransfer {
  status: 'receiving' | 'ready' | 'not_found' | 'no_response' | 'failed';
  error?: string;
}

export async function getLogFiles(adminApiKey: string): Promise<LogFileRecord[]> {
  const response = await fetch('/api/admin/log-files', {
    headers: getAdminHeaders(adminApiKey),
  });
  return (await readJsonResponse(response)) as LogFileRecord[];
}

function requireLogFiles(lastFileNumber: number | null): number {
  if (lastFileNumber === null) throw new Error('The device is offline.');
  if (lastFileNumber === 0) throw new Error('No log files on the device.');
  return lastFileNumber;
}

// Returns the last log file number; throws when the device is offline or has no files.
export async function connectDevice(
  deviceId: string,
  adminApiKey: string,
): Promise<number> {
  const response = await fetch(`/api/admin/devices/${encodeURIComponent(deviceId)}/status`, {
    headers: getAdminHeaders(adminApiKey),
  });
  const { lastFileNumber } = (await readJsonResponse(response)) as DeviceStatus;
  return requireLogFiles(lastFileNumber);
}

// Resolves when the backend has saved the whole file; otherwise throws the reason.
export async function requestLogFile(
  deviceId: string,
  fileNumber: number,
  adminApiKey: string,
  onStatus: (lastFileNumber: number | null) => void,
): Promise<void> {
  const deviceUrl = `/api/admin/devices/${encodeURIComponent(deviceId)}`;
  const headers = getAdminHeaders(adminApiKey);
  const { lastFileNumber } = (await readJsonResponse(
    await fetch(`${deviceUrl}/log-files/${fileNumber}`, { method: 'POST', headers }),
  )) as DeviceStatus;
  onStatus(lastFileNumber);
  if (fileNumber > requireLogFiles(lastFileNumber)) {
    throw new Error('This file does not exist on the device.');
  }

  let transfer: LogTransfer | null;
  do {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    transfer = (await readJsonResponse(
      await fetch(`${deviceUrl}/log-transfer`, { headers }),
    )) as LogTransfer | null;
  } while (transfer?.status === 'receiving');

  if (transfer?.status === 'ready') return;
  if (transfer?.status === 'not_found') {
    throw new Error('This file does not exist on the device.');
  }
  if (transfer?.status === 'no_response') {
    const status = (await readJsonResponse(
      await fetch(`${deviceUrl}/status`, { headers }),
    )) as DeviceStatus;
    onStatus(status.lastFileNumber);
    requireLogFiles(status.lastFileNumber);
    throw new Error('The device is online but did not send the file. Please try again.');
  }
  throw new Error(transfer?.error ?? 'The log file request failed. Please try again.');
}

export async function downloadLogFile(
  file: LogFileRecord,
  adminApiKey: string,
): Promise<void> {
  const fileUrl = `/api/admin/devices/${encodeURIComponent(file.deviceId)}/log-files/${file.fileNumber}`;
  const headers = getAdminHeaders(adminApiKey);
  const response = await fetch(`${fileUrl}/download`, { headers });
  if (!response.ok) {
    await readJsonResponse(response);
  }
  await savePreparedFileLocally(
    new File([await response.blob()], file.fileName, { type: 'application/octet-stream' }),
    { description: 'Log file', accept: { 'application/octet-stream': ['.bin'] } },
  );
  // The file is on this computer now, so remove it from the database.
  await readJsonResponse(await fetch(fileUrl, { method: 'DELETE', headers }));
}
