/** Synthetic demo data only. Idempotent: safe to run repeatedly. */
import { Prisma, type CancellationPolicy, type MealPlan, type Role, type User } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { prisma } from '../src/db.js';

const PASSWORD = process.env.SEED_PASSWORD ?? 'TripSphere#2026';
const D = (v: string) => new Prisma.Decimal(v);
const day = (offset: number) => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + offset);
  return d;
};

const USERS: [string, string, Role][] = [
  ['admin@tripsphere.test', 'Asha Admin', 'ADMIN'],
  ['support@tripsphere.test', 'Sam Support', 'SUPPORT_AGENT'],
  ['manager@tripsphere.test', 'Meera Manager', 'PROPERTY_MANAGER'],
  ['manager2@tripsphere.test', 'Mohan Manager', 'PROPERTY_MANAGER'],
  ['traveler@tripsphere.test', 'Tara Traveler', 'TRAVELER'],
  ['traveler2@tripsphere.test', 'Tejas Traveler', 'TRAVELER'],
];

type Room = {
  name: string;
  bed: string;
  size: number;
  base: number;
  max: number;
  total: number;
  plans: [string, string, string, string, MealPlan, CancellationPolicy][];
};
type Hotel = {
  slug: string;
  name: string;
  city: string;
  country: string;
  address: string;
  tz: string;
  stars: number;
  rating: string;
  reviews: number;
  amenities: string[];
  lat: string;
  lng: string;
  manager: number;
  desc: string;
  rooms: Room[];
};

const std = (rate: string): Room['plans'] => [
  ['FLEX', 'Flexible', rate, '0', 'ROOM_ONLY', 'FLEXIBLE'],
  ['BB', 'Bed & Breakfast', (Number(rate) * 1.15).toFixed(2), '0', 'BREAKFAST', 'MODERATE'],
  ['SAVER', 'Advance Saver', rate, '15', 'ROOM_ONLY', 'NON_REFUNDABLE'],
];

const HOTELS: Hotel[] = [
  {
    slug: 'azure-sands-goa',
    name: 'Azure Sands Beach Resort',
    city: 'Goa',
    country: 'India',
    address: 'Candolim Beach Road',
    tz: 'Asia/Kolkata',
    stars: 5,
    rating: '4.7',
    reviews: 1240,
    amenities: ['wifi', 'pool', 'spa', 'beach', 'breakfast', 'parking'],
    lat: '15.5180',
    lng: '73.7620',
    manager: 2,
    desc: 'Beachfront resort with an infinity pool, Goan seafood kitchen and sunset deck.',
    rooms: [
      { name: 'Garden Deluxe', bed: 'King', size: 32, base: 2, max: 3, total: 8, plans: std('7200.00') },
      { name: 'Sea View Suite', bed: 'King', size: 55, base: 2, max: 4, total: 3, plans: std('14500.00') },
    ],
  },
  {
    slug: 'palm-grove-goa',
    name: 'Palm Grove Homestay',
    city: 'Goa',
    country: 'India',
    address: 'Assagao Village',
    tz: 'Asia/Kolkata',
    stars: 3,
    rating: '4.5',
    reviews: 310,
    amenities: ['wifi', 'breakfast', 'parking'],
    lat: '15.5960',
    lng: '73.7680',
    manager: 3,
    desc: 'Portuguese-era villa turned family homestay, ten minutes from Anjuna.',
    rooms: [
      { name: 'Courtyard Room', bed: 'Queen', size: 22, base: 2, max: 2, total: 5, plans: std('3200.00') },
    ],
  },
  {
    slug: 'pink-city-haveli-jaipur',
    name: 'Pink City Haveli',
    city: 'Jaipur',
    country: 'India',
    address: 'Johari Bazaar',
    tz: 'Asia/Kolkata',
    stars: 4,
    rating: '4.6',
    reviews: 870,
    amenities: ['wifi', 'pool', 'breakfast', 'heritage'],
    lat: '26.9196',
    lng: '75.8236',
    manager: 2,
    desc: 'Restored 18th-century haveli with rooftop dining facing Nahargarh Fort.',
    rooms: [
      { name: 'Heritage Room', bed: 'Queen', size: 26, base: 2, max: 3, total: 6, plans: std('5400.00') },
      { name: 'Maharaja Suite', bed: 'King', size: 48, base: 2, max: 4, total: 2, plans: std('11800.00') },
    ],
  },
  {
    slug: 'marine-drive-mumbai',
    name: 'Marine Drive Business Hotel',
    city: 'Mumbai',
    country: 'India',
    address: 'Netaji Subhash Chandra Bose Road',
    tz: 'Asia/Kolkata',
    stars: 4,
    rating: '4.3',
    reviews: 2100,
    amenities: ['wifi', 'gym', 'breakfast', 'parking', 'workspace'],
    lat: '18.9430',
    lng: '72.8230',
    manager: 3,
    desc: "Business hotel on the Queen's Necklace with co-working floor and 24h gym.",
    rooms: [
      { name: 'City King', bed: 'King', size: 24, base: 2, max: 2, total: 10, plans: std('6800.00') },
      { name: 'Bay View Executive', bed: 'King', size: 34, base: 2, max: 3, total: 4, plans: std('9800.00') },
    ],
  },
  {
    slug: 'cedar-lodge-manali',
    name: 'Cedar Lodge',
    city: 'Manali',
    country: 'India',
    address: 'Old Manali Road',
    tz: 'Asia/Kolkata',
    stars: 3,
    rating: '4.4',
    reviews: 450,
    amenities: ['wifi', 'breakfast', 'mountain-view', 'parking'],
    lat: '32.2550',
    lng: '77.1800',
    manager: 2,
    desc: 'Timber lodge among deodars with bonfire evenings and Beas river walks.',
    rooms: [
      { name: 'Valley View', bed: 'Queen', size: 20, base: 2, max: 3, total: 7, plans: std('3900.00') },
    ],
  },
  {
    slug: 'lake-palace-udaipur',
    name: 'Lakeshore Palace',
    city: 'Udaipur',
    country: 'India',
    address: 'Lal Ghat, Lake Pichola',
    tz: 'Asia/Kolkata',
    stars: 5,
    rating: '4.8',
    reviews: 960,
    amenities: ['wifi', 'pool', 'spa', 'heritage', 'breakfast'],
    lat: '24.5790',
    lng: '73.6830',
    manager: 3,
    desc: 'Lakeside palace hotel with boat transfers and Mewari cuisine.',
    rooms: [
      { name: 'Lake View Deluxe', bed: 'King', size: 36, base: 2, max: 3, total: 5, plans: std('9500.00') },
      { name: 'Royal Suite', bed: 'King', size: 70, base: 2, max: 4, total: 1, plans: std('24000.00') },
    ],
  },
  {
    slug: 'spice-harbour-kochi',
    name: 'Spice Harbour Inn',
    city: 'Kochi',
    country: 'India',
    address: 'Fort Kochi, Princess Street',
    tz: 'Asia/Kolkata',
    stars: 3,
    rating: '4.2',
    reviews: 380,
    amenities: ['wifi', 'breakfast', 'heritage'],
    lat: '9.9658',
    lng: '76.2421',
    manager: 2,
    desc: 'Colonial warehouse inn near the Chinese fishing nets.',
    rooms: [
      { name: 'Warehouse Loft', bed: 'Queen', size: 28, base: 2, max: 3, total: 6, plans: std('4100.00') },
    ],
  },
  {
    slug: 'skyline-delhi',
    name: 'Skyline Aerocity',
    city: 'Delhi',
    country: 'India',
    address: 'Aerocity, IGI Airport',
    tz: 'Asia/Kolkata',
    stars: 4,
    rating: '4.1',
    reviews: 1500,
    amenities: ['wifi', 'gym', 'pool', 'parking', 'airport-shuttle'],
    lat: '28.5490',
    lng: '77.1200',
    manager: 3,
    desc: 'Airport hotel with soundproofed rooms and free shuttle.',
    rooms: [
      { name: 'Superior Twin', bed: 'Twin', size: 26, base: 2, max: 2, total: 12, plans: std('5900.00') },
    ],
  },
];

async function main() {
  const hash = await bcrypt.hash(PASSWORD, 10);
  const users: User[] = [];
  for (const [email, fullName, role] of USERS) {
    users.push(
      await prisma.user.upsert({
        where: { email },
        update: { role, isActive: true },
        create: { email, fullName, role, passwordHash: hash },
      }),
    );
  }

  for (const h of HOTELS) {
    if (await prisma.property.findUnique({ where: { slug: h.slug } })) continue;
    await prisma.$transaction(async (tx) => {
      const p = await tx.property.create({
        data: {
          slug: h.slug,
          name: h.name,
          city: h.city,
          country: h.country,
          address: h.address,
          timezone: h.tz,
          starRating: h.stars,
          guestRating: D(h.rating),
          reviewCount: h.reviews,
          amenities: h.amenities,
          images: [],
          latitude: D(h.lat),
          longitude: D(h.lng),
          description: h.desc,
          managerId: users[h.manager]!.id,
        },
      });
      for (const r of h.rooms) {
        const rt = await tx.roomType.create({
          data: {
            propertyId: p.id,
            name: r.name,
            bedType: r.bed,
            sizeSqm: r.size,
            baseOccupancy: r.base,
            maxOccupancy: r.max,
            totalRooms: r.total,
            amenities: ['ac', 'tv', 'safe'],
          },
        });
        for (const [code, name, rate, disc, meal, policy] of r.plans) {
          await tx.ratePlan.create({
            data: {
              roomTypeId: rt.id,
              code,
              name,
              baseRate: D(rate),
              discountPercent: D(disc),
              extraGuestFee: D('1200.00'),
              mealPlan: meal,
              cancellationPolicy: policy,
            },
          });
        }
        await tx.roomInventory.createMany({
          data: Array.from({ length: 180 }, (_, i) => ({
            roomTypeId: rt.id,
            date: day(i),
            totalUnits: r.total,
          })),
        });
      }
      const year = new Date().getUTCFullYear();
      await tx.seasonalRate.createMany({
        data: [
          {
            propertyId: p.id,
            name: 'Festive peak',
            startDate: new Date(`${year}-12-20`),
            endDate: new Date(`${year + 1}-01-05`),
            multiplier: D('1.350'),
          },
          {
            propertyId: p.id,
            name: 'Monsoon value',
            startDate: new Date(`${year + 1}-06-15`),
            endDate: new Date(`${year + 1}-09-15`),
            multiplier: D('0.850'),
          },
        ],
      });
    });
  }
  console.log(
    `Seeded ${users.length} users and ${HOTELS.length} properties. Demo password: ${process.env.SEED_PASSWORD ? '(from SEED_PASSWORD)' : PASSWORD}`,
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
