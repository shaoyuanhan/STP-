function buildSQDispatchPayload(task, carrier) {
  return {
    taskNo: task.task_no,
    orderNo: task.order_no,
    plateNo: task.plate_no ?? null,
    carrierNo: carrier.external_carrier_id || carrier.carrier_code || null,
    pickupArea: task.pickup_area,
    pickupAddress: task.pickup_address,
    pickupContact: task.pickup_contact,
    pickupPhone: task.pickup_phone,
    shipLocation: task.ship_location,
    startLongitude: task.start_longitude,
    startLatitude: task.start_latitude,
    deliveryArea: task.delivery_area,
    deliveryAddress: task.delivery_address,
    receiverName: task.receiver_name,
    receiverPhone: task.receiver_phone,
    endLongitude: task.end_longitude,
    endLatitude: task.end_latitude,
    taskType: task.task_type || 'DELIVERY',
    systemEstimatedArriveTime: task.system_estimated_arrive_time ?? null,
  };
}

module.exports = { buildSQDispatchPayload };
