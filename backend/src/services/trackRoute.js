const { query } = require('../db');
const { fetchDrivingPath } = require('./amapRoute');

const MIN_ROUTE_DISTANCE_M = 300;
const MAX_DETOUR_RATIO = 4;

function coordinate(longitude, latitude) {
  if (longitude === null || longitude === undefined || longitude === '') return null;
  if (latitude === null || latitude === undefined || latitude === '') return null;
  const lng = Number(longitude);
  const lat = Number(latitude);
  return Number.isFinite(lng) && Number.isFinite(lat) ? [lng, lat] : null;
}

function distance(a, b) {
  const rad = (value) => value * Math.PI / 180;
  const dLat = rad(b[1] - a[1]);
  const dLng = rad(b[0] - a[0]);
  const value = Math.sin(dLat / 2) ** 2
    + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(value));
}

async function saveStatus(trackId, status, route = null, error = null) {
  await query(
    `UPDATE transport_track
        SET route_path = ?, route_distance = ?, route_duration = ?, route_status = ?, route_error = ?
      WHERE id = ?`,
    [route ? JSON.stringify(route.path) : null, route?.distance ?? null, route?.duration ?? null,
      status, error, trackId]
  );
  return { status, route, error };
}

async function planTrackRoute(trackId) {
  const rows = await query(
    `SELECT tr.id, tr.task_id, tr.longitude, tr.latitude, tr.report_time, tr.route_status,
            t.start_longitude, t.start_latitude
       FROM transport_track tr
       JOIN shipping_task t ON t.id = tr.task_id
      WHERE tr.id = ? AND tr.deleted = 0`,
    [trackId]
  );
  const track = rows[0];
  if (!track) return null;
  if (track.route_status) return { status: track.route_status, existing: true };

  const previous = await query(
    `SELECT longitude, latitude FROM transport_track
      WHERE task_id = ? AND deleted = 0 AND id <> ?
        AND (report_time < ? OR (report_time = ? AND id < ?))
      ORDER BY report_time DESC, id DESC LIMIT 1`,
    [track.task_id, track.id, track.report_time, track.report_time, track.id]
  );
  const from = previous.length
    ? coordinate(previous[0].longitude, previous[0].latitude)
    : coordinate(track.start_longitude, track.start_latitude);
  const to = coordinate(track.longitude, track.latitude);
  if (!from || !to) return saveStatus(trackId, 'SKIPPED', null, '缺少上一有效点或发运起点坐标');

  const straight = distance(from, to);
  if (straight < MIN_ROUTE_DISTANCE_M) return saveStatus(trackId, 'SKIPPED');

  let route;
  try {
    route = await fetchDrivingPath(from, to);
  } catch (error) {
    return saveStatus(trackId, 'FAILED', null, String(error.message).slice(0, 255));
  }
  if (route.distance > straight * MAX_DETOUR_RATIO) {
    return saveStatus(trackId, 'REJECTED', null, '导航里程超过直线距离4倍');
  }
  return saveStatus(trackId, 'SUCCESS', route);
}

module.exports = { planTrackRoute, distance };
