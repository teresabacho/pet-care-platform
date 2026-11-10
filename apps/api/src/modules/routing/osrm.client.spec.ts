import { FetchLike, OsrmClient } from './osrm.client';

function fakeFetch(body: unknown, ok = true, status = 200) {
  const calls: string[] = [];
  const fn: FetchLike = async (url) => {
    calls.push(url);
    return { ok, status, json: async () => body };
  };
  return { fn, calls };
}

describe('OsrmClient', () => {
  const points = [
    { lat: 49.8419, lng: 24.0315 },
    { lat: 49.7955, lng: 24.0555 },
  ];

  it('requests /table with lng,lat order and rounds the matrix', async () => {
    const { fn, calls } = fakeFetch({
      code: 'Ok',
      durations: [
        [0, 838.2],
        [639.6, 0],
      ],
      distances: [
        [0, 8130.6],
        [6496.4, 0],
      ],
    });
    const client = new OsrmClient({
      baseUrl: 'http://osrm:5000/',
      profile: 'car',
      fetch: fn,
    });

    const matrix = await client.table(points);

    expect(calls[0]).toBe(
      'http://osrm:5000/table/v1/driving/24.031500,49.841900;24.055500,49.795500?annotations=duration,distance',
    );
    expect(matrix).toEqual({
      durations: [
        [0, 838],
        [640, 0],
      ],
      distances: [
        [0, 8131],
        [6496, 0],
      ],
      source: 'osrm',
      profile: 'car',
    });
  });

  it('throws when a pair is unreachable', async () => {
    const { fn } = fakeFetch({
      code: 'Ok',
      durations: [
        [0, null],
        [1, 0],
      ],
      distances: [
        [0, 1],
        [1, 0],
      ],
    });
    await expect(
      new OsrmClient({ baseUrl: 'http://x', fetch: fn }).table(points),
    ).rejects.toThrow('no route between points 0 and 1');
  });

  it('throws on OSRM errors', async () => {
    const { fn } = fakeFetch(
      { code: 'InvalidQuery', message: 'bad coords' },
      false,
      400,
    );
    await expect(
      new OsrmClient({ baseUrl: 'http://x', fetch: fn }).table(points),
    ).rejects.toThrow('OSRM 400 InvalidQuery: bad coords');
  });

  it('parses /nearest into lat/lng', async () => {
    const { fn, calls } = fakeFetch({
      code: 'Ok',
      waypoints: [
        {
          location: [24.029261, 49.841967],
          distance: 161.3,
          name: 'Театральна вулиця',
        },
      ],
    });
    const snapped = await new OsrmClient({
      baseUrl: 'http://x',
      fetch: fn,
    }).nearest(points[0]);

    expect(calls[0]).toBe(
      'http://x/nearest/v1/driving/24.031500,49.841900?number=1',
    );
    expect(snapped).toEqual({
      location: { lat: 49.841967, lng: 24.029261 },
      distance: 161.3,
      name: 'Театральна вулиця',
    });
  });

  it('returns the route geometry', async () => {
    const coordinates = [
      [24.03, 49.84],
      [24.05, 49.8],
    ];
    const { fn } = fakeFetch({
      code: 'Ok',
      routes: [{ distance: 8130, duration: 838, geometry: { coordinates } }],
    });
    const route = await new OsrmClient({
      baseUrl: 'http://x',
      fetch: fn,
    }).route(points);
    expect(route).toEqual({ distance: 8130, duration: 838, coordinates });
  });
});
