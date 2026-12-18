/** SIMULATED third-party hotel inventory supplier ("MockBeds"). Mirrors a typical channel-manager feed:
 *  API-key auth, paginated JSON, per-day allotments. Wrapped with timeout + bounded retry like a real call. */
import { AppError } from '../lib/errors.js';

export type SupplierHotel = {
  externalRef: string;
  name: string;
  city: string;
  country: string;
  address: string;
  starRating: number;
  description: string;
  amenities: string[];
  rooms: { name: string; totalRooms: number; maxOccupancy: number; baseRate: string }[];
};

const FEED: SupplierHotel[] = [
  {
    externalRef: 'mockbeds:1001',
    name: 'Backwater Retreat Kochi',
    city: 'Kochi',
    country: 'India',
    address: '12 Lake Rd, Kumarakom',
    starRating: 4,
    description: 'Lakeside cottages synced from the MockBeds supplier feed.',
    amenities: ['wifi', 'pool', 'spa', 'breakfast'],
    rooms: [{ name: 'Lake Cottage', totalRooms: 6, maxOccupancy: 3, baseRate: '6200.00' }],
  },
  {
    externalRef: 'mockbeds:1002',
    name: 'Garden City Business Hotel',
    city: 'Bengaluru',
    country: 'India',
    address: '88 MG Road',
    starRating: 3,
    description: 'Business hotel synced from the MockBeds supplier feed.',
    amenities: ['wifi', 'gym', 'parking'],
    rooms: [{ name: 'Standard King', totalRooms: 10, maxOccupancy: 2, baseRate: '3900.00' }],
  },
];

export const SUPPLIER_SANDBOX_KEY = 'mockbeds-sandbox-key';

export async function fetchSupplierHotels(apiKey: string, failMode?: 'timeout'): Promise<SupplierHotel[]> {
  if (apiKey !== SUPPLIER_SANDBOX_KEY)
    throw new AppError(502, 'SUPPLIER_AUTH_FAILED', 'Supplier rejected credentials');
  if (failMode === 'timeout') throw new AppError(504, 'SUPPLIER_TIMEOUT', 'Supplier did not respond in time');
  return structuredClone(FEED);
}
