import { z } from 'zod';
import { ProductiveAPIClient } from '../api/client.js';
import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { ProductiveBookingCreate, ProductiveBookingUpdate } from '../api/types.js';

// Schema definitions

const listBookingsSchema = z.object({
  person_id: z.string().optional(),
  service_id: z.string().optional(),
  event_id: z.string().optional(),
  booking_type: z.enum(['service', 'event']).optional(),
  started_on_after: z.string().optional(),
  ended_on_before: z.string().optional(),
  draft: z.boolean().optional(),
  limit: z.number().min(1).max(200).default(30).optional(),
});

const getBookingSchema = z.object({
  booking_id: z.string().min(1, 'Booking ID is required'),
});

const createBookingSchema = z.object({
  person_id: z.string().min(1, 'Person ID is required'),
  started_on: z.string().min(1, 'Start date is required'),
  ended_on: z.string().min(1, 'End date is required'),
  service_id: z.string().optional(),
  event_id: z.string().optional(),
  time: z.number().optional(),
  percentage: z.number().min(1).max(100).optional(),
  total_time: z.number().optional(),
  note: z.string().optional(),
  draft: z.boolean().optional(),
});

const updateBookingSchema = z.object({
  booking_id: z.string().min(1, 'Booking ID is required'),
  started_on: z.string().optional(),
  ended_on: z.string().optional(),
  time: z.number().optional(),
  percentage: z.number().min(1).max(100).optional(),
  total_time: z.number().optional(),
  note: z.string().optional(),
  draft: z.boolean().optional(),
});

const deleteBookingSchema = z.object({
  booking_id: z.string().min(1, 'Booking ID is required'),
});

const getPersonBookingsSchema = z.object({
  person_id: z.string().min(1, 'Person ID is required'),
  started_on_after: z.string().optional(),
  ended_on_before: z.string().optional(),
  booking_type: z.enum(['service', 'event']).optional(),
  include_tentative: z.boolean().default(true).optional(),
  limit: z.number().min(1).max(200).default(50).optional(),
});

const getAvailabilitySchema = z.object({
  person_id: z.string().min(1, 'Person ID is required'),
  start_date: z.string().min(1, 'Start date is required'),
  end_date: z.string().min(1, 'End date is required'),
  daily_capacity_minutes: z.number().default(480).optional(),
  exclude_weekends: z.boolean().default(true).optional(),
  include_tentative: z.boolean().default(false).optional(),
});

// Helper functions

function formatBookingType(booking: { relationships?: { service?: { data: unknown }; event?: { data: unknown } } }): string {
  if (booking.relationships?.service?.data) {
    return 'Budget (Service)';
  }
  if (booking.relationships?.event?.data) {
    return 'Absence (Event)';
  }
  return 'Unknown';
}

function formatAllocationMethod(attributes: { time?: number; percentage?: number; total_time?: number }): string {
  if (attributes.time) {
    const hours = Math.floor(attributes.time / 60);
    const minutes = attributes.time % 60;
    return `${hours}h ${minutes}m per day`;
  }
  if (attributes.percentage) {
    return `${attributes.percentage}% of daily capacity`;
  }
  if (attributes.total_time) {
    const hours = Math.floor(attributes.total_time / 60);
    const minutes = attributes.total_time % 60;
    return `${hours}h ${minutes}m total`;
  }
  return 'Not specified';
}

function getWorkingDays(startDate: string, endDate: string, excludeWeekends: boolean): number {
  const start = new Date(startDate);
  const end = new Date(endDate);
  let count = 0;

  const current = new Date(start);
  while (current <= end) {
    const dayOfWeek = current.getDay();
    if (!excludeWeekends || (dayOfWeek !== 0 && dayOfWeek !== 6)) {
      count++;
    }
    current.setDate(current.getDate() + 1);
  }

  return count;
}

// Tool implementations

export async function listBookingsTool(
  client: ProductiveAPIClient,
  args: unknown,
  config?: { PRODUCTIVE_USER_ID?: string }
): Promise<{ content: Array<{ type: string; text: string }> }> {
  try {
    const params = listBookingsSchema.parse(args || {});

    // Handle "me" reference
    let personId = params.person_id;
    if (personId === 'me') {
      if (!config?.PRODUCTIVE_USER_ID) {
        throw new McpError(
          ErrorCode.InvalidParams,
          'Cannot use "me" reference - PRODUCTIVE_USER_ID is not configured in environment'
        );
      }
      personId = config.PRODUCTIVE_USER_ID;
    }

    const response = await client.listBookings({
      person_id: personId,
      service_id: params.service_id,
      event_id: params.event_id,
      started_on_after: params.started_on_after,
      ended_on_before: params.ended_on_before,
      draft: params.draft,
      limit: params.limit,
    });

    if (!response || !response.data || response.data.length === 0) {
      return {
        content: [{
          type: 'text',
          text: 'No bookings found matching the criteria.',
        }],
      };
    }

    // Filter by booking type if specified
    let bookings = response.data;
    if (params.booking_type === 'service') {
      bookings = bookings.filter(b => b.relationships?.service?.data);
    } else if (params.booking_type === 'event') {
      bookings = bookings.filter(b => b.relationships?.event?.data);
    }

    const bookingsText = bookings.filter(b => b && b.attributes).map(booking => {
      const personIdRef = booking.relationships?.person?.data?.id;
      const serviceId = booking.relationships?.service?.data?.id;
      const eventId = booking.relationships?.event?.data?.id;
      const draftStatus = booking.attributes.draft ? ' [TENTATIVE]' : '';

      return `- Booking ID: ${booking.id}${draftStatus}
  Type: ${formatBookingType(booking)}
  Period: ${booking.attributes.started_on} to ${booking.attributes.ended_on}
  Allocation: ${formatAllocationMethod(booking.attributes)}
  ${personIdRef ? `Person ID: ${personIdRef}` : ''}
  ${serviceId ? `Service ID: ${serviceId}` : ''}
  ${eventId ? `Event ID: ${eventId}` : ''}
  ${booking.attributes.note ? `Note: ${booking.attributes.note}` : ''}`;
    }).join('\n\n');

    const summary = `Found ${bookings.length} booking${bookings.length !== 1 ? 's' : ''}${response.meta?.total_count ? ` (showing ${bookings.length} of ${response.meta.total_count})` : ''}:\n\n${bookingsText}`;

    return {
      content: [{
        type: 'text',
        text: summary,
      }],
    };
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Invalid parameters: ${error.errors.map(e => e.message).join(', ')}`
      );
    }

    throw new McpError(
      ErrorCode.InternalError,
      error instanceof Error ? error.message : 'Unknown error occurred'
    );
  }
}

export async function getBookingTool(
  client: ProductiveAPIClient,
  args: unknown
): Promise<{ content: Array<{ type: string; text: string }> }> {
  try {
    const params = getBookingSchema.parse(args);

    const response = await client.getBooking(params.booking_id);
    const booking = response.data;

    const personId = booking.relationships?.person?.data?.id;
    const serviceId = booking.relationships?.service?.data?.id;
    const eventId = booking.relationships?.event?.data?.id;
    const draftStatus = booking.attributes.draft ? 'Tentative (Draft)' : 'Confirmed';

    let text = `Booking Details:\n\n`;
    text += `ID: ${booking.id}\n`;
    text += `Status: ${draftStatus}\n`;
    text += `Type: ${formatBookingType(booking)}\n`;
    text += `Period: ${booking.attributes.started_on} to ${booking.attributes.ended_on}\n`;
    text += `Allocation: ${formatAllocationMethod(booking.attributes)}\n`;

    if (personId) {
      text += `Person ID: ${personId}\n`;
    }
    if (serviceId) {
      text += `Service ID: ${serviceId}\n`;
    }
    if (eventId) {
      text += `Event ID: ${eventId}\n`;
    }
    if (booking.attributes.note) {
      text += `Note: ${booking.attributes.note}\n`;
    }
    if (booking.attributes.approved_at) {
      text += `Approved at: ${booking.attributes.approved_at}\n`;
    }
    if (booking.attributes.rejected_at) {
      text += `Rejected at: ${booking.attributes.rejected_at}\n`;
    }
    if (booking.attributes.canceled_at) {
      text += `Canceled at: ${booking.attributes.canceled_at}\n`;
    }
    text += `Created: ${booking.attributes.created_at}\n`;
    text += `Updated: ${booking.attributes.updated_at}\n`;

    return {
      content: [{
        type: 'text',
        text: text,
      }],
    };
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Invalid parameters: ${error.errors.map(e => e.message).join(', ')}`
      );
    }

    throw new McpError(
      ErrorCode.InternalError,
      error instanceof Error ? error.message : 'Unknown error occurred'
    );
  }
}

export async function createBookingTool(
  client: ProductiveAPIClient,
  args: unknown,
  config?: { PRODUCTIVE_USER_ID?: string }
): Promise<{ content: Array<{ type: string; text: string }> }> {
  try {
    const params = createBookingSchema.parse(args);

    // Validate that either service_id or event_id is provided
    if (!params.service_id && !params.event_id) {
      throw new McpError(
        ErrorCode.InvalidParams,
        'Either service_id (for budget booking) or event_id (for absence booking) must be provided'
      );
    }

    if (params.service_id && params.event_id) {
      throw new McpError(
        ErrorCode.InvalidParams,
        'Cannot provide both service_id and event_id - choose one booking type'
      );
    }

    // Validate that at least one allocation method is provided
    if (!params.time && !params.percentage && !params.total_time) {
      throw new McpError(
        ErrorCode.InvalidParams,
        'At least one allocation method must be provided: time (minutes/day), percentage, or total_time'
      );
    }

    // Handle "me" reference
    let personId = params.person_id;
    if (personId === 'me') {
      if (!config?.PRODUCTIVE_USER_ID) {
        throw new McpError(
          ErrorCode.InvalidParams,
          'Cannot use "me" reference - PRODUCTIVE_USER_ID is not configured in environment'
        );
      }
      personId = config.PRODUCTIVE_USER_ID;
    }

    const bookingData: ProductiveBookingCreate = {
      data: {
        type: 'bookings',
        attributes: {
          started_on: params.started_on,
          ended_on: params.ended_on,
          time: params.time,
          percentage: params.percentage,
          total_time: params.total_time,
          note: params.note,
          draft: params.draft,
        },
        relationships: {
          person: {
            data: {
              id: personId,
              type: 'people',
            },
          },
        },
      },
    };

    if (params.service_id) {
      bookingData.data.relationships.service = {
        data: {
          id: params.service_id,
          type: 'services',
        },
      };
    }

    if (params.event_id) {
      bookingData.data.relationships.event = {
        data: {
          id: params.event_id,
          type: 'events',
        },
      };
    }

    const response = await client.createBooking(bookingData);
    const booking = response.data;

    let text = `Booking created successfully!\n\n`;
    text += `ID: ${booking.id}\n`;
    text += `Type: ${formatBookingType(booking)}\n`;
    text += `Period: ${booking.attributes.started_on} to ${booking.attributes.ended_on}\n`;
    text += `Allocation: ${formatAllocationMethod(booking.attributes)}\n`;
    text += `Status: ${booking.attributes.draft ? 'Tentative (Draft)' : 'Confirmed'}\n`;
    text += `Person ID: ${personId}`;
    if (params.person_id === 'me') {
      text += ` (me)`;
    }
    text += `\n`;
    if (params.service_id) {
      text += `Service ID: ${params.service_id}\n`;
    }
    if (params.event_id) {
      text += `Event ID: ${params.event_id}\n`;
    }
    if (params.note) {
      text += `Note: ${params.note}\n`;
    }

    return {
      content: [{
        type: 'text',
        text: text,
      }],
    };
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Invalid parameters: ${error.errors.map(e => e.message).join(', ')}`
      );
    }

    throw new McpError(
      ErrorCode.InternalError,
      error instanceof Error ? error.message : 'Unknown error occurred'
    );
  }
}

export async function updateBookingTool(
  client: ProductiveAPIClient,
  args: unknown
): Promise<{ content: Array<{ type: string; text: string }> }> {
  try {
    const params = updateBookingSchema.parse(args);

    // Ensure at least one field is being updated
    const hasUpdate = params.started_on || params.ended_on ||
                      params.time || params.percentage || params.total_time ||
                      params.note !== undefined || params.draft !== undefined;

    if (!hasUpdate) {
      throw new McpError(
        ErrorCode.InvalidParams,
        'At least one field must be provided for update'
      );
    }

    const bookingData: ProductiveBookingUpdate = {
      data: {
        type: 'bookings',
        id: params.booking_id,
        attributes: {},
      },
    };

    if (params.started_on) {
      bookingData.data.attributes!.started_on = params.started_on;
    }
    if (params.ended_on) {
      bookingData.data.attributes!.ended_on = params.ended_on;
    }
    if (params.time !== undefined) {
      bookingData.data.attributes!.time = params.time;
    }
    if (params.percentage !== undefined) {
      bookingData.data.attributes!.percentage = params.percentage;
    }
    if (params.total_time !== undefined) {
      bookingData.data.attributes!.total_time = params.total_time;
    }
    if (params.note !== undefined) {
      bookingData.data.attributes!.note = params.note;
    }
    if (params.draft !== undefined) {
      bookingData.data.attributes!.draft = params.draft;
    }

    const response = await client.updateBooking(params.booking_id, bookingData);
    const booking = response.data;

    let text = `Booking updated successfully!\n\n`;
    text += `ID: ${booking.id}\n`;
    text += `Type: ${formatBookingType(booking)}\n`;
    text += `Period: ${booking.attributes.started_on} to ${booking.attributes.ended_on}\n`;
    text += `Allocation: ${formatAllocationMethod(booking.attributes)}\n`;
    text += `Status: ${booking.attributes.draft ? 'Tentative (Draft)' : 'Confirmed'}\n`;
    text += `Updated: ${booking.attributes.updated_at}\n`;

    return {
      content: [{
        type: 'text',
        text: text,
      }],
    };
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Invalid parameters: ${error.errors.map(e => e.message).join(', ')}`
      );
    }

    throw new McpError(
      ErrorCode.InternalError,
      error instanceof Error ? error.message : 'Unknown error occurred'
    );
  }
}

export async function deleteBookingTool(
  client: ProductiveAPIClient,
  args: unknown
): Promise<{ content: Array<{ type: string; text: string }> }> {
  try {
    const params = deleteBookingSchema.parse(args);

    await client.deleteBooking(params.booking_id);

    return {
      content: [{
        type: 'text',
        text: `Booking ${params.booking_id} deleted successfully.`,
      }],
    };
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Invalid parameters: ${error.errors.map(e => e.message).join(', ')}`
      );
    }

    throw new McpError(
      ErrorCode.InternalError,
      error instanceof Error ? error.message : 'Unknown error occurred'
    );
  }
}

export async function getPersonBookingsTool(
  client: ProductiveAPIClient,
  args: unknown,
  config?: { PRODUCTIVE_USER_ID?: string }
): Promise<{ content: Array<{ type: string; text: string }> }> {
  try {
    const params = getPersonBookingsSchema.parse(args);

    // Handle "me" reference
    let personId = params.person_id;
    if (personId === 'me') {
      if (!config?.PRODUCTIVE_USER_ID) {
        throw new McpError(
          ErrorCode.InvalidParams,
          'Cannot use "me" reference - PRODUCTIVE_USER_ID is not configured in environment'
        );
      }
      personId = config.PRODUCTIVE_USER_ID;
    }

    const response = await client.listBookings({
      person_id: personId,
      started_on_after: params.started_on_after,
      ended_on_before: params.ended_on_before,
      draft: params.include_tentative ? undefined : false,
      limit: params.limit,
    });

    if (!response || !response.data || response.data.length === 0) {
      const personLabel = params.person_id === 'me' ? 'you' : `person ${personId}`;
      return {
        content: [{
          type: 'text',
          text: `No bookings found for ${personLabel}.`,
        }],
      };
    }

    // Filter by booking type if specified
    let bookings = response.data;
    if (params.booking_type === 'service') {
      bookings = bookings.filter(b => b.relationships?.service?.data);
    } else if (params.booking_type === 'event') {
      bookings = bookings.filter(b => b.relationships?.event?.data);
    }

    const personLabel = params.person_id === 'me' ? 'you' : `person ${personId}`;
    const bookingsText = bookings.filter(b => b && b.attributes).map(booking => {
      const serviceId = booking.relationships?.service?.data?.id;
      const eventId = booking.relationships?.event?.data?.id;
      const draftStatus = booking.attributes.draft ? ' [TENTATIVE]' : '';

      return `- ${booking.attributes.started_on} to ${booking.attributes.ended_on}${draftStatus}
  ID: ${booking.id}
  Type: ${formatBookingType(booking)}
  Allocation: ${formatAllocationMethod(booking.attributes)}
  ${serviceId ? `Service ID: ${serviceId}` : ''}
  ${eventId ? `Event ID: ${eventId}` : ''}
  ${booking.attributes.note ? `Note: ${booking.attributes.note}` : ''}`;
    }).join('\n\n');

    const summary = `Bookings for ${personLabel} (${bookings.length} found):\n\n${bookingsText}`;

    return {
      content: [{
        type: 'text',
        text: summary,
      }],
    };
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Invalid parameters: ${error.errors.map(e => e.message).join(', ')}`
      );
    }

    throw new McpError(
      ErrorCode.InternalError,
      error instanceof Error ? error.message : 'Unknown error occurred'
    );
  }
}

export async function getAvailabilityTool(
  client: ProductiveAPIClient,
  args: unknown,
  config?: { PRODUCTIVE_USER_ID?: string }
): Promise<{ content: Array<{ type: string; text: string }> }> {
  try {
    const params = getAvailabilitySchema.parse(args);

    // Handle "me" reference
    let personId = params.person_id;
    if (personId === 'me') {
      if (!config?.PRODUCTIVE_USER_ID) {
        throw new McpError(
          ErrorCode.InvalidParams,
          'Cannot use "me" reference - PRODUCTIVE_USER_ID is not configured in environment'
        );
      }
      personId = config.PRODUCTIVE_USER_ID;
    }

    // Get all bookings for the person in the date range
    const response = await client.listBookings({
      person_id: personId,
      started_on_after: params.start_date,
      ended_on_before: params.end_date,
      draft: params.include_tentative ? undefined : false,
      limit: 200,
    });

    const dailyCapacity = params.daily_capacity_minutes ?? 480;
    const workingDays = getWorkingDays(params.start_date, params.end_date, params.exclude_weekends ?? true);
    const totalCapacity = workingDays * dailyCapacity;

    // Calculate booked time
    let totalBookedMinutes = 0;
    const bookings = response?.data || [];

    // Build a map of booked minutes per day
    const dailyBooked: Record<string, number> = {};

    for (const booking of bookings) {
      const bookingStart = new Date(booking.attributes.started_on);
      const bookingEnd = new Date(booking.attributes.ended_on);
      const rangeStart = new Date(params.start_date);
      const rangeEnd = new Date(params.end_date);

      // Clamp booking dates to our range
      const effectiveStart = bookingStart < rangeStart ? rangeStart : bookingStart;
      const effectiveEnd = bookingEnd > rangeEnd ? rangeEnd : bookingEnd;

      const current = new Date(effectiveStart);
      while (current <= effectiveEnd) {
        const dayOfWeek = current.getDay();
        const shouldCount = !(params.exclude_weekends ?? true) || (dayOfWeek !== 0 && dayOfWeek !== 6);

        if (shouldCount) {
          const dateKey = current.toISOString().split('T')[0];
          let minutesForDay = 0;

          if (booking.attributes.time) {
            minutesForDay = booking.attributes.time;
          } else if (booking.attributes.percentage) {
            minutesForDay = Math.round(dailyCapacity * booking.attributes.percentage / 100);
          } else if (booking.attributes.total_time) {
            const bookingDays = getWorkingDays(
              booking.attributes.started_on,
              booking.attributes.ended_on,
              params.exclude_weekends ?? true
            );
            minutesForDay = Math.round(booking.attributes.total_time / bookingDays);
          }

          dailyBooked[dateKey] = (dailyBooked[dateKey] || 0) + minutesForDay;
        }

        current.setDate(current.getDate() + 1);
      }
    }

    // Sum up total booked minutes
    for (const minutes of Object.values(dailyBooked)) {
      totalBookedMinutes += minutes;
    }

    const availableMinutes = Math.max(0, totalCapacity - totalBookedMinutes);
    const utilizationPercent = totalCapacity > 0 ? Math.round((totalBookedMinutes / totalCapacity) * 100) : 0;

    // Generate daily breakdown
    const dailyBreakdown: string[] = [];
    const current = new Date(params.start_date);
    const end = new Date(params.end_date);

    while (current <= end) {
      const dayOfWeek = current.getDay();
      const shouldCount = !(params.exclude_weekends ?? true) || (dayOfWeek !== 0 && dayOfWeek !== 6);

      if (shouldCount) {
        const dateKey = current.toISOString().split('T')[0];
        const booked = dailyBooked[dateKey] || 0;
        const available = Math.max(0, dailyCapacity - booked);
        const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const dayName = dayNames[dayOfWeek];

        const bookedHours = Math.floor(booked / 60);
        const bookedMins = booked % 60;
        const availableHours = Math.floor(available / 60);
        const availableMins = available % 60;

        dailyBreakdown.push(
          `  ${dateKey} (${dayName}): Booked ${bookedHours}h ${bookedMins}m | Available ${availableHours}h ${availableMins}m`
        );
      }

      current.setDate(current.getDate() + 1);
    }

    const personLabel = params.person_id === 'me' ? 'you' : `person ${personId}`;
    const totalCapacityHours = Math.floor(totalCapacity / 60);
    const totalCapacityMins = totalCapacity % 60;
    const totalBookedHours = Math.floor(totalBookedMinutes / 60);
    const totalBookedMins = totalBookedMinutes % 60;
    const availableHours = Math.floor(availableMinutes / 60);
    const availableMins = availableMinutes % 60;

    let text = `Availability for ${personLabel}\n`;
    text += `Period: ${params.start_date} to ${params.end_date}\n`;
    text += `Working days: ${workingDays}\n\n`;
    text += `Summary:\n`;
    text += `  Total Capacity: ${totalCapacityHours}h ${totalCapacityMins}m\n`;
    text += `  Booked: ${totalBookedHours}h ${totalBookedMins}m\n`;
    text += `  Available: ${availableHours}h ${availableMins}m\n`;
    text += `  Utilization: ${utilizationPercent}%\n\n`;
    text += `Daily Breakdown:\n`;
    text += dailyBreakdown.join('\n');

    if (bookings.length > 0) {
      text += `\n\nExisting Bookings (${bookings.length}):\n`;
      for (const booking of bookings) {
        const draftStatus = booking.attributes.draft ? ' [TENTATIVE]' : '';
        text += `  - ${booking.id}: ${booking.attributes.started_on} to ${booking.attributes.ended_on}${draftStatus}\n`;
      }
    }

    return {
      content: [{
        type: 'text',
        text: text,
      }],
    };
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Invalid parameters: ${error.errors.map(e => e.message).join(', ')}`
      );
    }

    throw new McpError(
      ErrorCode.InternalError,
      error instanceof Error ? error.message : 'Unknown error occurred'
    );
  }
}

// Tool definitions

export const listBookingsDefinition = {
  name: 'list_bookings',
  description: 'List bookings from the Productive.io resource planner with optional filters. Bookings can be budget bookings (allocated to a service) or absence bookings (allocated to an event like vacation).',
  inputSchema: {
    type: 'object',
    properties: {
      person_id: {
        type: 'string',
        description: 'Filter by person ID (use "me" for configured user)',
      },
      service_id: {
        type: 'string',
        description: 'Filter by service ID (for budget bookings)',
      },
      event_id: {
        type: 'string',
        description: 'Filter by event ID (for absence bookings)',
      },
      booking_type: {
        type: 'string',
        enum: ['service', 'event'],
        description: 'Filter by booking type: "service" for budget bookings, "event" for absences',
      },
      started_on_after: {
        type: 'string',
        description: 'Filter bookings starting after this date (YYYY-MM-DD)',
      },
      ended_on_before: {
        type: 'string',
        description: 'Filter bookings ending before this date (YYYY-MM-DD)',
      },
      draft: {
        type: 'boolean',
        description: 'Filter by draft status (true = tentative, false = confirmed)',
      },
      limit: {
        type: 'number',
        description: 'Number of bookings to return (1-200, default: 30)',
        minimum: 1,
        maximum: 200,
      },
    },
  },
};

export const getBookingDefinition = {
  name: 'get_booking',
  description: 'Get detailed information about a specific booking by ID',
  inputSchema: {
    type: 'object',
    properties: {
      booking_id: {
        type: 'string',
        description: 'The ID of the booking to retrieve',
      },
    },
    required: ['booking_id'],
  },
};

export const createBookingDefinition = {
  name: 'create_booking',
  description: 'Create a new booking in the resource planner. Use service_id for budget bookings (work allocation) or event_id for absence bookings (vacation, sick leave). Must specify allocation using time (minutes/day), percentage, or total_time.',
  inputSchema: {
    type: 'object',
    properties: {
      person_id: {
        type: 'string',
        description: 'ID of the person to book (use "me" for configured user)',
      },
      started_on: {
        type: 'string',
        description: 'Start date in YYYY-MM-DD format',
      },
      ended_on: {
        type: 'string',
        description: 'End date in YYYY-MM-DD format',
      },
      service_id: {
        type: 'string',
        description: 'Service ID for budget booking (mutually exclusive with event_id)',
      },
      event_id: {
        type: 'string',
        description: 'Event ID for absence booking (mutually exclusive with service_id)',
      },
      time: {
        type: 'number',
        description: 'Minutes per day (e.g., 480 = 8 hours/day)',
      },
      percentage: {
        type: 'number',
        description: 'Percentage of daily capacity (1-100, e.g., 50 = half day)',
      },
      total_time: {
        type: 'number',
        description: 'Total minutes for the entire booking period',
      },
      note: {
        type: 'string',
        description: 'Optional note for the booking',
      },
      draft: {
        type: 'boolean',
        description: 'Create as tentative/draft booking (default: false)',
      },
    },
    required: ['person_id', 'started_on', 'ended_on'],
  },
};

export const updateBookingDefinition = {
  name: 'update_booking',
  description: 'Update an existing booking in the resource planner',
  inputSchema: {
    type: 'object',
    properties: {
      booking_id: {
        type: 'string',
        description: 'The ID of the booking to update',
      },
      started_on: {
        type: 'string',
        description: 'New start date in YYYY-MM-DD format',
      },
      ended_on: {
        type: 'string',
        description: 'New end date in YYYY-MM-DD format',
      },
      time: {
        type: 'number',
        description: 'New minutes per day',
      },
      percentage: {
        type: 'number',
        description: 'New percentage of daily capacity (1-100)',
      },
      total_time: {
        type: 'number',
        description: 'New total minutes for the booking period',
      },
      note: {
        type: 'string',
        description: 'New note for the booking',
      },
      draft: {
        type: 'boolean',
        description: 'Set draft/tentative status',
      },
    },
    required: ['booking_id'],
  },
};

export const deleteBookingDefinition = {
  name: 'delete_booking',
  description: 'Delete a booking from the resource planner',
  inputSchema: {
    type: 'object',
    properties: {
      booking_id: {
        type: 'string',
        description: 'The ID of the booking to delete',
      },
    },
    required: ['booking_id'],
  },
};

export const getPersonBookingsDefinition = {
  name: 'get_person_bookings',
  description: 'Get all bookings for a specific person. Convenience wrapper for list_bookings with person filter. Supports "me" for the configured user.',
  inputSchema: {
    type: 'object',
    properties: {
      person_id: {
        type: 'string',
        description: 'Person ID (use "me" for configured user)',
      },
      started_on_after: {
        type: 'string',
        description: 'Filter bookings starting after this date (YYYY-MM-DD)',
      },
      ended_on_before: {
        type: 'string',
        description: 'Filter bookings ending before this date (YYYY-MM-DD)',
      },
      booking_type: {
        type: 'string',
        enum: ['service', 'event'],
        description: 'Filter by type: "service" for work, "event" for absences',
      },
      include_tentative: {
        type: 'boolean',
        description: 'Include tentative/draft bookings (default: true)',
      },
      limit: {
        type: 'number',
        description: 'Number of bookings to return (1-200, default: 50)',
      },
    },
    required: ['person_id'],
  },
};

export const getAvailabilityDefinition = {
  name: 'get_availability',
  description: 'Calculate availability and utilization for a person over a date range. Shows capacity, booked time, available time, and daily breakdown.',
  inputSchema: {
    type: 'object',
    properties: {
      person_id: {
        type: 'string',
        description: 'Person ID (use "me" for configured user)',
      },
      start_date: {
        type: 'string',
        description: 'Start date in YYYY-MM-DD format',
      },
      end_date: {
        type: 'string',
        description: 'End date in YYYY-MM-DD format',
      },
      daily_capacity_minutes: {
        type: 'number',
        description: 'Daily capacity in minutes (default: 480 = 8 hours)',
      },
      exclude_weekends: {
        type: 'boolean',
        description: 'Exclude weekends from calculation (default: true)',
      },
      include_tentative: {
        type: 'boolean',
        description: 'Include tentative/draft bookings in calculation (default: false)',
      },
    },
    required: ['person_id', 'start_date', 'end_date'],
  },
};
