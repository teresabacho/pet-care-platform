/**
 * Routing core: pure functions and an OSRM HTTP client, no Nest / DB dependencies.
 * Used by the experiment scripts in tools/routing and, later, by the booking reachability
 * check and "Сплануй мій день" through a thin Nest service.
 */
export * from './routing.types';
export * from './evaluate-route';
export * from './greedy.solver';
export * from './osrm.client';
export * from './day-generator';
export * from './lviv-areas';
