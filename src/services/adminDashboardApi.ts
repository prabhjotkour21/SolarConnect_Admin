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
